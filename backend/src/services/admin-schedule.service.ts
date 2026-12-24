/**
 * Agenda, blocked periods and hours (F3.2, F4.16).
 *
 * One detailing team works in the Detailcenter and on site, so every slot uses the same capacity.
 * F4.16: a slot is occupied by a confirmed or completed appointment and by an active request
 * (requested, under review, accepted) that was submitted with a chosen start time; a request
 * without a slot is a preference and never blocks. Cancelling a request frees its slot. The agenda
 * shows what exists; free start times are only calculated by the availability engine.
 *
 * Changes that could invalidate an occupied slot take the scheduling lock (`app.booking_schedule`),
 * so they serialise with scheduleAndConfirm and with new reservations:
 * - a blocked period may not overlap an appointment or reserved request (cancel or move it first);
 * - new detailing work hours must still contain every future appointment and reservation.
 * The exclusion constraint on booking_requests stays the last line of defence against overlap.
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import {
  scheduleWindowProblem,
  travelBufferConflicts,
  type WorkHoursDay,
} from "../../../packages/domain/src/index.ts";
import { authorize } from "../auth/permissions.ts";
import type { Database, Executor } from "../db/client.ts";
import {
  blockedPeriods,
  bookingRequests,
  detailingWorkHours,
  openingHours,
} from "../db/schema/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import { physicalLocation } from "../repositories/availability.ts";
import { blockedRange, localDate, localMoment } from "../repositories/booking-requests.ts";
import { DomainError } from "../repositories/errors.ts";
import { settings } from "./catalog.service.ts";
import {
  actingStaff,
  bump,
  changes,
  lockVersioned,
  paged,
  writeAudit,
  type Page,
} from "./admin-support.ts";

const lockSchedule = (tx: Executor) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.booking_schedule'))`);

const hhmm = (value: string | null) => (value ? value.slice(0, 5) : null);
const nextDay = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// ---- Agenda ------------------------------------------------------------------------------------

/**
 * Everything in a period of at most 62 days, in the business time zone:
 * - `appointments`: every row with a slot: confirmed and completed appointments (`appointment`),
 *   active requests holding a chosen start time (`reservation`, not confirmed) and cancelled ones
 *   for history (`cancelled_appointment`); `blocksCapacity` is true for all but cancelled rows;
 * - `requests`: open requests without a slot whose preferred or alternative date falls in the
 *   period, shown as preferences;
 * - `blockedPeriods` overlapping the period, and the configured detailing work hours.
 */
export async function scheduleView(
  db: Executor,
  principal: Principal,
  period: { from: string; to: string },
) {
  authorize(principal, "schedule:read");
  const { timezone, travelBufferMinutes } = await settings(db);
  const start = sql`(${period.from}::date)::timestamp AT TIME ZONE ${timezone}`;
  const end = sql`(${nextDay(period.to)}::date)::timestamp AT TIME ZONE ${timezone}`;
  const r = bookingRequests;
  const appointments = await db
    .select({
      id: r.id,
      reference: r.reference,
      status: r.status,
      location: r.location,
      contactFirstName: r.contactFirstName,
      contactLastName: r.contactLastName,
      vehicleCategoryName: r.vehicleCategoryName,
      travelZoneName: r.travelZoneName,
      scheduledStartAt: r.scheduledStartAt,
      scheduledEndAt: r.scheduledEndAt,
      totalDurationMinutes: r.totalDurationMinutes,
      // Only to compare places (F4.17); never part of the answer.
      street: r.street,
      postcode: r.postcode,
      city: r.city,
      services: sql<string[]>`ARRAY(
        SELECT i.service_name FROM app.booking_request_items i
        WHERE i.booking_request_id = "booking_requests"."id" ORDER BY i.sort_order)`,
      version: r.version,
    })
    .from(r)
    .where(
      and(
        sql`${r.scheduledStartAt} IS NOT NULL`,
        sql`tstzrange(${r.scheduledStartAt}, ${r.scheduledEndAt}, '[)') && tstzrange(${start}, ${end}, '[)')`,
      ),
    )
    .orderBy(asc(r.scheduledStartAt));
  const requests = await db
    .select({
      id: r.id,
      reference: r.reference,
      status: r.status,
      location: r.location,
      contactFirstName: r.contactFirstName,
      contactLastName: r.contactLastName,
      preferredDate: r.preferredDate,
      alternativeDate: r.alternativeDate,
      preferredPeriod: r.preferredPeriod,
      version: r.version,
    })
    .from(r)
    .where(
      and(
        inArray(r.status, ["requested", "under_review", "accepted"]),
        sql`${r.scheduledStartAt} IS NULL`,
        or(
          and(gte(r.preferredDate, period.from), lte(r.preferredDate, period.to)),
          and(gte(r.alternativeDate, period.from), lte(r.alternativeDate, period.to)),
        ),
      ),
    )
    .orderBy(asc(r.preferredDate), asc(r.createdAt));
  const blocks = await db
    .select()
    .from(blockedPeriods)
    .where(and(lte(blockedPeriods.startsOn, period.to), gte(blockedPeriods.endsOn, period.from)))
    .orderBy(asc(blockedPeriods.startsOn));
  // F4.17: consecutive active appointments at different places that lie closer together than
  // the owner's travel buffer (for example planned before the buffer existed). Detected only;
  // nothing is moved. The buffer is extra space between appointments, never treatment time.
  const active = appointments
    .filter((a) => a.status !== "cancelled")
    .map((a) => ({
      reference: a.reference,
      start: a.scheduledStartAt!.getTime(),
      end: a.scheduledEndAt!.getTime(),
      location: physicalLocation(a.location, a),
    }));
  const travelConflicts =
    travelBufferMinutes === null
      ? []
      : travelBufferConflicts(active, travelBufferMinutes).map((c) => ({
          earlierReference: c.earlier.reference,
          laterReference: c.later.reference,
          gapMinutes: c.gapMinutes,
          missingMinutes: c.missingMinutes,
        }));
  return {
    timezone,
    from: period.from,
    to: period.to,
    detailingWorkHours: (await hours(db, "detailing")).days,
    travelBufferMinutes,
    travelConflicts,
    appointments: appointments.map(({ street: _s, postcode: _p, city: _c, ...a }) => ({
      ...a,
      kind:
        a.status === "cancelled"
          ? "cancelled_appointment"
          : a.status === "confirmed" || a.status === "completed"
            ? "appointment"
            : "reservation",
      blocksCapacity: a.status !== "cancelled",
    })),
    requests: requests.map((q) => ({ ...q, kind: "request", blocksCapacity: false })),
    blockedPeriods: blocks.map(presentBlock),
  };
}

// ---- Blocked periods ---------------------------------------------------------------------------

type BlockRow = typeof blockedPeriods.$inferSelect;
const presentBlock = (row: BlockRow) => ({
  id: row.id,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  startTime: hhmm(row.startTime),
  endTime: hhmm(row.endTime),
  wholeDays: row.startTime === null,
  reason: row.reason,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  version: row.version,
});

export async function listBlockedPeriods(
  db: Executor,
  principal: Principal,
  filter: Page & { from?: string | undefined; to?: string | undefined },
) {
  authorize(principal, "schedule:read");
  const where = and(
    filter.to ? lte(blockedPeriods.startsOn, filter.to) : undefined,
    filter.from ? gte(blockedPeriods.endsOn, filter.from) : undefined,
  );
  const rows = await db
    .select()
    .from(blockedPeriods)
    .where(where)
    .orderBy(desc(blockedPeriods.startsOn), asc(blockedPeriods.id))
    .limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(blockedPeriods)
    .where(where);
  return paged(rows.map(presentBlock), filter, count?.total ?? 0);
}

export interface BlockInput {
  startsOn: string;
  endsOn: string;
  startTime: string | null;
  endTime: string | null;
  reason: string;
}

function validBlock(block: BlockInput) {
  if (block.startsOn > block.endsOn) {
    throw new DomainError("PROFILE_INVALID", "Dates", [
      { path: ["endsOn"], message: "Het einde ligt voor het begin." },
    ]);
  }
  if ((block.startTime === null) !== (block.endTime === null)) {
    throw new DomainError("PROFILE_INVALID", "Times", [
      { path: ["endTime"], message: "Geef begin- en einduur samen, of geen van beide." },
    ]);
  }
  if (block.startTime && block.endTime && block.startTime >= block.endTime) {
    throw new DomainError("PROFILE_INVALID", "Times", [
      { path: ["endTime"], message: "Het einduur ligt voor het beginuur." },
    ]);
  }
}

/** Appointments and reserved requests that a block would cover; such a block is refused. */
async function appointmentsUnderBlock(tx: Executor, block: BlockInput, timeZone: string) {
  const result = await tx.execute<{ reference: string; scheduled_start_at: Date }>(sql`
    WITH b AS (
      SELECT ${block.startsOn}::date AS starts_on, ${block.endsOn}::date AS ends_on,
             ${block.startTime}::time AS start_time, ${block.endTime}::time AS end_time
    )
    SELECT r.reference, r.scheduled_start_at FROM app.booking_requests r, b
    WHERE r.status IN ('requested', 'under_review', 'accepted', 'confirmed')
      AND r.scheduled_start_at IS NOT NULL
      AND tstzrange(r.scheduled_start_at, r.scheduled_end_at, '[)') && ${blockedRange(timeZone)}
    ORDER BY r.scheduled_start_at`);
  return result.rows.map((row) => ({
    reference: row.reference,
    scheduledStartAt: new Date(row.scheduled_start_at),
  }));
}

async function refuseOverAppointments(tx: Executor, block: BlockInput) {
  const { timezone } = await settings(tx);
  const covered = await appointmentsUnderBlock(tx, block, timezone);
  if (covered.length > 0) {
    throw new DomainError("BLOCK_CONFLICT", "The period covers appointments or reservations", {
      appointments: covered,
    });
  }
}

const blockAudit = (block: BlockInput) => ({
  startsOn: block.startsOn,
  endsOn: block.endsOn,
  startTime: block.startTime,
  endTime: block.endTime,
  reason: block.reason,
});

export async function createBlockedPeriod(
  db: Database,
  principal: Principal,
  input: BlockInput & { requestId?: string },
) {
  validBlock(input);
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "schedule:blocks:manage");
    await lockSchedule(tx);
    await refuseOverAppointments(tx, input);
    const [row] = await tx
      .insert(blockedPeriods)
      .values({ ...blockAudit(input), createdBy: actor.id })
      .returning();
    await writeAudit(tx, {
      actor,
      entity: "blocked_period",
      entityId: row!.id,
      action: "create",
      change: "blocked_period_create",
      before: null,
      after: blockAudit(input),
      requestId: input.requestId,
    });
    return presentBlock(row!);
  });
}

export async function updateBlockedPeriod(
  db: Database,
  principal: Principal,
  input: Partial<BlockInput> & { id: string; expectedVersion: number; requestId?: string },
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "schedule:blocks:manage");
    await lockSchedule(tx);
    const row = await lockVersioned(tx, blockedPeriods, input.id, input.expectedVersion);
    const current: BlockInput = {
      startsOn: row.startsOn,
      endsOn: row.endsOn,
      startTime: hhmm(row.startTime),
      endTime: hhmm(row.endTime),
      reason: row.reason,
    };
    const next: BlockInput = {
      startsOn: input.startsOn ?? current.startsOn,
      endsOn: input.endsOn ?? current.endsOn,
      startTime: input.startTime !== undefined ? input.startTime : current.startTime,
      endTime: input.endTime !== undefined ? input.endTime : current.endTime,
      reason: input.reason ?? current.reason,
    };
    validBlock(next);
    const diff = changes(current, next);
    if (diff.changed.length === 0) return presentBlock(row);
    await refuseOverAppointments(tx, next);
    const [updated] = await tx
      .update(blockedPeriods)
      .set({ ...next, version: bump(blockedPeriods.version) })
      .where(eq(blockedPeriods.id, row.id))
      .returning();
    await writeAudit(tx, {
      actor,
      entity: "blocked_period",
      entityId: row.id,
      action: "update",
      change: "blocked_period_update",
      before: { ...diff.before, version: row.version },
      after: { ...diff.after, version: row.version + 1 },
      requestId: input.requestId,
    });
    return presentBlock(updated!);
  });
}

/**
 * Removing a block frees the period again. A block that already ended stays as history: removing
 * it would rewrite why the calendar was closed (409 INVALID_STATE).
 */
export async function deleteBlockedPeriod(
  db: Database,
  principal: Principal,
  input: { id: string; expectedVersion: number; requestId?: string; now?: Date },
) {
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "schedule:blocks:manage");
    await lockSchedule(tx);
    const row = await lockVersioned(tx, blockedPeriods, input.id, input.expectedVersion);
    const { timezone } = await settings(tx);
    if (row.endsOn < localDate(input.now ?? new Date(), timezone)) {
      throw new DomainError("INVALID_STATE", "A past blocked period stays as history");
    }
    await tx.delete(blockedPeriods).where(eq(blockedPeriods.id, row.id));
    await writeAudit(tx, {
      actor,
      entity: "blocked_period",
      entityId: row.id,
      action: "delete",
      change: "blocked_period_delete",
      before: {
        ...blockAudit({
          startsOn: row.startsOn,
          endsOn: row.endsOn,
          startTime: hhmm(row.startTime),
          endTime: hhmm(row.endTime),
          reason: row.reason,
        }),
        version: row.version,
      },
      after: null,
      requestId: input.requestId,
    });
  });
}

// ---- Opening hours and detailing work hours ----------------------------------------------------

export type HoursKind = "opening" | "detailing";
export type DayInput =
  | { weekday: number; status: "open"; opensAt: string; closesAt: string }
  | { weekday: number; status: "closed" }
  | { weekday: number; status: "not_configured" };

const tableOf = (kind: HoursKind) => (kind === "opening" ? openingHours : detailingWorkHours);

interface HoursRow {
  weekday: number;
  closed: boolean;
  opensAt: string | null;
  closesAt: string | null;
}

const presentDay = (weekday: number, row: HoursRow | undefined) =>
  !row
    ? { weekday, status: "not_configured" as const, opensAt: null, closesAt: null }
    : row.closed
      ? { weekday, status: "closed" as const, opensAt: null, closesAt: null }
      : {
          weekday,
          status: "open" as const,
          opensAt: hhmm(row.opensAt),
          closesAt: hhmm(row.closesAt),
        };

/**
 * The week, Monday (1) to Sunday (7). A weekday without a row is `not_configured`: for detailing
 * it blocks confirming appointments on that day; nothing is filled in by default. `revision`
 * identifies this exact week for optimistic locking.
 */
async function hours(db: Executor, kind: HoursKind) {
  const table = tableOf(kind);
  const rows: HoursRow[] = await db.select().from(table).orderBy(asc(table.weekday));
  const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) =>
    presentDay(
      weekday,
      rows.find((row) => row.weekday === weekday),
    ),
  );
  const revision = createHash("sha256")
    .update(JSON.stringify(days))
    .digest("base64url")
    .slice(0, 22);
  return { days, revision };
}

export async function getHours(db: Executor, principal: Principal, kind: HoursKind) {
  authorize(principal, "work_hours:manage");
  return hours(db, kind);
}

const toWorkHours = (days: ReturnType<typeof presentDay>[]): WorkHoursDay[] =>
  days
    .filter((d) => d.status !== "not_configured")
    .map((d) => ({
      weekday: d.weekday,
      closed: d.status === "closed",
      startsAt: d.opensAt,
      endsAt: d.closesAt,
    }));

/**
 * Replaces the listed weekdays (others stay as they are). For detailing work hours the result must
 * still contain every confirmed appointment that has not ended yet: otherwise 409
 * WORK_HOURS_CONFLICT with the affected references, and nothing changes.
 */
export async function putHours(
  db: Database,
  principal: Principal,
  kind: HoursKind,
  input: { days: DayInput[]; revision: string; requestId?: string; now?: Date },
) {
  if (kind === "opening" && input.days.some((d) => d.status === "not_configured")) {
    throw new DomainError("PROFILE_INVALID", "Opening hours", [
      { path: ["days"], message: "Openingsuren zijn open of gesloten." },
    ]);
  }
  return db.transaction(async (tx) => {
    const actor = await actingStaff(tx, principal, "work_hours:manage");
    await lockSchedule(tx);
    const current = await hours(tx, kind);
    if (current.revision !== input.revision) {
      throw new DomainError("VERSION_CONFLICT", "Hours changed meanwhile", {
        currentRevision: current.revision,
      });
    }
    const next = current.days.map((day) => {
      const change = input.days.find((d) => d.weekday === day.weekday);
      if (!change) return day;
      return change.status === "open"
        ? {
            weekday: day.weekday,
            status: "open" as const,
            opensAt: change.opensAt,
            closesAt: change.closesAt,
          }
        : { weekday: day.weekday, status: change.status, opensAt: null, closesAt: null };
    });
    const changed = next.filter(
      (day, i) => JSON.stringify(day) !== JSON.stringify(current.days[i]),
    );
    if (changed.length === 0) return current;

    if (kind === "detailing") {
      const { timezone } = await settings(tx);
      const planned = await tx
        .select({
          reference: bookingRequests.reference,
          scheduledStartAt: bookingRequests.scheduledStartAt,
          scheduledEndAt: bookingRequests.scheduledEndAt,
          totalDurationMinutes: bookingRequests.totalDurationMinutes,
        })
        .from(bookingRequests)
        .where(
          and(
            inArray(bookingRequests.status, ["requested", "under_review", "accepted", "confirmed"]),
            sql`${bookingRequests.scheduledStartAt} IS NOT NULL`,
            sql`${bookingRequests.scheduledEndAt} > ${(input.now ?? new Date()).toISOString()}::timestamptz`,
          ),
        );
      const workHours = toWorkHours(next);
      const conflicts = planned.filter(
        (a) =>
          scheduleWindowProblem(
            localMoment(a.scheduledStartAt!, timezone),
            localMoment(a.scheduledEndAt!, timezone),
            workHours,
            a.totalDurationMinutes ?? undefined,
          ) !== null,
      );
      if (conflicts.length > 0) {
        throw new DomainError("WORK_HOURS_CONFLICT", "Appointments or reservations fall outside", {
          appointments: conflicts.map((a) => ({
            reference: a.reference,
            scheduledStartAt: a.scheduledStartAt,
          })),
        });
      }
    }

    const table = tableOf(kind);
    for (const day of changed) {
      if (day.status === "not_configured") {
        await tx.delete(table).where(eq(table.weekday, day.weekday));
        continue;
      }
      const values = {
        weekday: day.weekday,
        closed: day.status === "closed",
        opensAt: day.opensAt,
        closesAt: day.closesAt,
      };
      await tx
        .insert(table)
        .values(values)
        .onConflictDoUpdate({
          target: table.weekday,
          set: { closed: values.closed, opensAt: values.opensAt, closesAt: values.closesAt },
        });
    }
    const result = await hours(tx, kind);
    await writeAudit(tx, {
      actor,
      entity: kind === "opening" ? "opening_hours" : "detailing_work_hours",
      entityId: "week",
      action: "update",
      change: kind === "opening" ? "opening_hours" : "detailing_work_hours",
      before: { days: changed.map((d) => current.days[d.weekday - 1]), revision: current.revision },
      after: { days: changed, revision: result.revision },
      requestId: input.requestId,
    });
    return result;
  });
}
