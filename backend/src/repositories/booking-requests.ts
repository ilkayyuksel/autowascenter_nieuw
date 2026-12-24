/**
 * Booking requests in real PostgreSQL transactions. A request carries a snapshot of services,
 * prices, zone and resolved durations. F4.16: a request submitted with a chosen start time holds
 * that slot while it is active (verified by the availability engine under the scheduling lock and
 * guarded by the exclusion constraint); it becomes a definitive appointment only through
 * scheduleAndConfirm, which needs every duration, a concrete final price and customer agreement.
 * All business rules come from packages/domain; the database enforces the invariants again.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  canTransition,
  confirmationProblems,
  isoWeekday,
  locationTypes,
  preferredDateProblem,
  priceBasis,
  quote,
  resolveDuration,
  resolveZone,
  samePriceBasis,
  scheduledEnd,
  scheduleWindowProblem,
  selectionViolations,
  totalDuration,
  type ActorType,
  type BookingStatus,
  type PriceBasis,
} from "../../../packages/domain/src/index.ts";
import { bookingCustomerSchema } from "../../../src/lib/demo-validation.ts";
import type { Database, Executor } from "../db/client.ts";
import {
  auditLog,
  blockedPeriods,
  bookingRequestItems,
  bookingRequests,
  bookingStatusEvents,
  businessSettings,
  detailingWorkHours,
  services,
  staffMembers,
  travelZones,
  vehicleCategories,
} from "../db/schema/index.ts";
import { loadCatalog, loadDurationEntries } from "./catalog.ts";
import { bookingProfileSnapshot } from "./customer-profile.ts";
import { DomainError, EXCLUSION_VIOLATION, sqlState } from "./errors.ts";
import { assertTravelBuffer, blockedRange, verifySlot } from "./availability.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const createBookingRequestInput = z
  .object({
    /** Verified customer from the session token; null for a guest. Never taken from the request body. */
    customerId: z.uuid().nullable().default(null),
    contact: z.object({
      firstName: z.string(),
      lastName: z.string(),
      email: z.string(),
      phone: z.string(),
      notes: z.string().default(""),
    }),
    location: z.enum(locationTypes),
    postcode: z.string().trim().optional(),
    street: z.string().trim().max(120).optional(),
    city: z.string().trim().max(80).optional(),
    coveredGarage: z.boolean().nullable().default(null),
    vehicle: z.string().min(1),
    vehicleMakeModel: z.string().trim().max(100).optional(),
    /** Preference only (requests without a chosen time, as before F4.16). */
    preferredDate: isoDate.optional(),
    alternativeDate: isoDate.optional(),
    preferredPeriod: z.enum(["morning", "afternoon", "no_preference"]).optional(),
    /**
     * F4.16: the start time the customer chose from GET /availability. Verified again in the
     * transaction and stored as the request's slot; the preference fields are then derived from it.
     */
    slotStartAt: z.iso.datetime({ offset: true }).optional(),
    services: z.array(z.string().min(1)).min(1).max(20),
    idempotencyKey: z.uuid().optional(),
    source: z.string().trim().min(1).max(30).default("web"),
  })
  .superRefine((value, ctx) => {
    const preference = value.preferredDate !== undefined && value.preferredPeriod !== undefined;
    if (value.slotStartAt === undefined && !preference)
      ctx.addIssue({
        code: "custom",
        path: ["slotStartAt"],
        message: "slot or preference required",
      });
    if (value.slotStartAt !== undefined && (value.preferredDate || value.alternativeDate))
      ctx.addIssue({
        code: "custom",
        path: ["preferredDate"],
        message: "slot and preference both given",
      });
  });
export type CreateBookingRequestInput = z.input<typeof createBookingRequestInput>;

export interface CreatedBookingRequest {
  id: string;
  reference: string;
  status: BookingStatus;
  /** true when an earlier request with the same idempotency key and payload was returned. */
  replayed: boolean;
}

/** Calendar date (YYYY-MM-DD) of a moment in the business time zone. */
export function localDate(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(moment);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface CreateBookingRequestOptions {
  /**
   * Total the customer saw (null when the indication had no total). When given and the server's
   * own calculation differs, nothing is stored and PRICE_CHANGED carries the new quote.
   */
  expectedTotalCents?: number | null;
  /**
   * At most `max` stored requests per subject (an HMAC of the client address) and calendar day in
   * the business time zone. Counted in this transaction, so parallel requests count correctly and
   * a request that fails later does not count.
   */
  dailyQuota?: { subject: string; max: number };
  /** Reject the same request (same fingerprint) submitted again within this many minutes. */
  duplicateWindowMinutes?: number;
  /**
   * Runs inside the transaction after a NEW request was stored (never on an idempotent replay),
   * e.g. to queue its e-mails (F4.5): both commit together or not at all.
   */
  afterCreate?: (tx: Executor, request: { id: string; reference: string }) => Promise<void>;
}

export async function createBookingRequest(
  db: Database,
  rawInput: CreateBookingRequestInput,
  now: Date = new Date(),
  options: CreateBookingRequestOptions = {},
): Promise<CreatedBookingRequest> {
  const parsed = createBookingRequestInput.safeParse(rawInput);
  if (!parsed.success)
    throw new DomainError("VALIDATION_FAILED", "Invalid booking request", parsed.error.issues);
  const input = parsed.data;
  const contact = bookingCustomerSchema.safeParse(input.contact);
  if (!contact.success)
    throw new DomainError("VALIDATION_FAILED", "Invalid contact details", contact.error.issues);

  const services = [...new Set(input.services)].sort();
  const slotStart = input.slotStartAt ? new Date(input.slotStartAt) : null;
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        input.customerId,
        contact.data.email.trim().toLowerCase(),
        input.location,
        input.postcode ?? null,
        input.vehicle,
        services,
        input.preferredDate ?? null,
        input.alternativeDate ?? null,
        input.preferredPeriod ?? null,
        // Same as before F4.16 for a request without a slot; one moment, however it was written.
        ...(slotStart ? [slotStart.toISOString()] : []),
      ]),
    )
    .digest("hex");
  // The rest of the stored snapshot. Not part of the duplicate fingerprint (a resubmission with
  // another note is still a duplicate), but an idempotency key must replay exactly one payload.
  const onSiteInput = input.location === "on_site";
  const snapshot: IdempotentSnapshot = {
    contactFirstName: contact.data.firstName,
    contactLastName: contact.data.lastName,
    contactPhone: contact.data.phone,
    street: onSiteInput ? (input.street ?? null) : null,
    city: onSiteInput ? (input.city ?? null) : null,
    coveredGarage: input.coveredGarage,
    vehicleMakeModel: input.vehicleMakeModel || null,
    notes: contact.data.notes || null,
  };

  try {
    return await db.transaction(async (tx) => {
      const windowMinutes = options.duplicateWindowMinutes ?? 0;
      const detectDuplicates = windowMinutes > 0;
      if (detectDuplicates) {
        // Serialises identical submissions so that two parallel duplicates cannot both pass. Taken
        // before the idempotency lookup, so a parallel retry with the same key sees the committed
        // first attempt as a replay instead of as a duplicate.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${fingerprint}))`);
      }

      if (input.idempotencyKey) {
        const replay = await findByIdempotencyKey(tx, input.idempotencyKey, fingerprint, snapshot);
        if (replay) return replay;
      }

      if (detectDuplicates) {
        const since = new Date(now.getTime() - windowMinutes * 60_000);
        const [duplicate] = await tx
          .select({ reference: bookingRequests.reference })
          .from(bookingRequests)
          .where(
            and(
              eq(bookingRequests.requestFingerprint, fingerprint),
              gt(bookingRequests.createdAt, since),
              ne(bookingRequests.status, "cancelled"),
            ),
          )
          .limit(1);
        if (duplicate) {
          throw new DomainError("DUPLICATE_REQUEST", "The same request was submitted moments ago", {
            reference: duplicate.reference,
          });
        }
      }

      const catalog = await loadCatalog(tx);
      const [settings] = await tx.select().from(businessSettings).where(eq(businessSettings.id, 1));
      if (!settings) throw new Error("business_settings is empty: run the catalogue seed first");

      const vehicle = catalog.vehicles.find((v) => v.slug === input.vehicle);
      if (!vehicle)
        throw new DomainError("UNKNOWN_VEHICLE", `Unknown vehicle category ${input.vehicle}`);

      const onSite = input.location === "on_site";
      const zone = onSite ? resolveZone(catalog, input.postcode ?? "") : null;
      if (onSite && !zone) {
        throw new DomainError("OUTSIDE_SERVICE_AREA", "No travel zone for this postcode", {
          postcode: input.postcode,
        });
      }

      const selection = {
        services,
        vehicle: vehicle.slug,
        location: input.location,
        zone: zone?.slug ?? null,
        coveredGarage: input.coveredGarage,
      };
      const violations = selectionViolations(catalog, selection);
      if (violations.length > 0)
        throw new DomainError("SELECTION_INVALID", "Selection breaks a rule", violations);
      const priced = quote(catalog, selection);
      if (priced.priceKind === null)
        throw new DomainError("SELECTION_INVALID", "Selection has no price indication");
      if (
        options.expectedTotalCents !== undefined &&
        options.expectedTotalCents !== priced.totalCents
      ) {
        throw new DomainError(
          "PRICE_CHANGED",
          "The price differs from the price the customer saw",
          {
            expectedTotalCents: options.expectedTotalCents,
            quote: priced,
          },
        );
      }

      if (!slotStart)
        await assertPreferredDates(tx, input.preferredDate!, input.alternativeDate, settings, now);

      const entries = await loadDurationEntries(tx);
      const duration = totalDuration(entries, services, vehicle.slug, input.location);

      if (options.dailyQuota) await countDailyQuota(tx, options.dailyQuota, now, settings.timezone);

      // F4.16: the chosen start time is checked again with the current duration, work hours,
      // blocked periods and every active slot, serialised with all other scheduling changes
      // (staff confirmations, blocks, work hours). The exclusion constraint is the last guard.
      let slot: Awaited<ReturnType<typeof verifySlot>> | null = null;
      if (slotStart) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.booking_schedule'))`);
        // F4.17: also the travel buffer to the previous and next appointment, compared with the
        // service address of this request's own snapshot (addresses of other customers count as
        // different places, exactly as in the public availability answer).
        slot = await verifySlot(tx, {
          startAt: slotStart,
          duration,
          now,
          location: input.location,
          address: {
            street: snapshot.street,
            postcode: onSite ? (input.postcode ?? null) : null,
            city: snapshot.city,
          },
          viewer: { kind: "public", customerId: input.customerId },
        });
      }

      const reference = await nextReference(tx, now, settings.timezone);
      const [request] = await tx
        .insert(bookingRequests)
        .values({
          reference,
          customerId: input.customerId,
          ...snapshot,
          // F4.10: the signed-in customer's profile as it is now (account type, company, billing).
          ...(input.customerId ? await bookingProfileSnapshot(tx, input.customerId) : {}),
          contactEmail: contact.data.email.trim().toLowerCase(),
          location: input.location,
          postcode: onSite ? (input.postcode ?? null) : null,
          travelZoneId: zone ? await zoneId(tx, zone.slug) : null,
          travelZoneName: zone?.name ?? null,
          vehicleCategoryId: await vehicleId(tx, vehicle.slug),
          vehicleCategoryName: vehicle.name,
          // With a slot the preference is its date; no period is guessed from the time of day.
          preferredDate: slot ? slot.date : input.preferredDate!,
          alternativeDate: slot ? null : (input.alternativeDate ?? null),
          preferredPeriod: slot ? "no_preference" : input.preferredPeriod!,
          scheduledStartAt: slot?.startAt ?? null,
          scheduledEndAt: slot?.endAt ?? null,
          servicesSubtotalCents: priced.servicesSubtotalCents,
          travelFeeCents: priced.travelFeeCents ?? 0,
          onSiteMinimumCents: onSite ? catalog.onSiteMinimumCents : null,
          priceKind: priced.priceKind,
          totalCents: priced.totalCents,
          totalDurationMinutes: slot ? slot.durationMinutes : duration.minutes,
          idempotencyKey: input.idempotencyKey ?? null,
          requestFingerprint: fingerprint,
          source: input.source,
        })
        .returning({
          id: bookingRequests.id,
          reference: bookingRequests.reference,
          status: bookingRequests.status,
        });
      if (!request) throw new Error("Insert returned no row");

      const serviceIds = await serviceIdsBySlug(tx);
      await tx.insert(bookingRequestItems).values(
        priced.lines.map((line, index) => ({
          bookingRequestId: request.id,
          serviceId: lookup(serviceIds, line.service.slug),
          serviceSlug: line.service.slug,
          serviceName: line.service.name,
          role: line.service.role,
          priceKind: line.priceKind,
          amountCents: line.amountCents,
          durationMinutes:
            resolveDuration(entries, line.service.slug, vehicle.slug, input.location)?.minutes ??
            null,
          sortOrder: index + 1,
        })),
      );
      await tx.insert(bookingStatusEvents).values({
        bookingRequestId: request.id,
        fromStatus: null,
        toStatus: "requested",
        actor: input.customerId ? "customer" : "guest",
        customerId: input.customerId,
      });
      if (options.afterCreate) await options.afterCreate(tx, request);
      return { ...request, replayed: false };
    });
  } catch (error) {
    // Two concurrent submissions with the same key: the loser returns the winner's request.
    if (input.idempotencyKey && sqlState(error) === "23505") {
      const replay = await findByIdempotencyKey(db, input.idempotencyKey, fingerprint, snapshot);
      if (replay) return replay;
    }
    // Another transaction took an overlapping slot first: the database refused this one.
    if (sqlState(error) === EXCLUSION_VIOLATION)
      throw new DomainError("SLOT_UNAVAILABLE", "The chosen start time is not available");
    throw error;
  }
}

/** Stored request fields outside the fingerprint that an idempotent replay must also match. */
interface IdempotentSnapshot {
  contactFirstName: string;
  contactLastName: string;
  contactPhone: string;
  street: string | null;
  city: string | null;
  coveredGarage: boolean | null;
  vehicleMakeModel: string | null;
  notes: string | null;
}
const snapshotKeys = [
  "contactFirstName",
  "contactLastName",
  "contactPhone",
  "street",
  "city",
  "coveredGarage",
  "vehicleMakeModel",
  "notes",
] as const satisfies readonly (keyof IdempotentSnapshot)[];

async function findByIdempotencyKey(
  db: Executor,
  key: string,
  fingerprint: string,
  snapshot: IdempotentSnapshot,
): Promise<CreatedBookingRequest | null> {
  const [existing] = await db
    .select({
      id: bookingRequests.id,
      reference: bookingRequests.reference,
      status: bookingRequests.status,
      fingerprint: bookingRequests.requestFingerprint,
      contactFirstName: bookingRequests.contactFirstName,
      contactLastName: bookingRequests.contactLastName,
      contactPhone: bookingRequests.contactPhone,
      street: bookingRequests.street,
      city: bookingRequests.city,
      coveredGarage: bookingRequests.coveredGarage,
      vehicleMakeModel: bookingRequests.vehicleMakeModel,
      notes: bookingRequests.notes,
    })
    .from(bookingRequests)
    .where(eq(bookingRequests.idempotencyKey, key));
  if (!existing) return null;
  if (
    existing.fingerprint !== fingerprint ||
    snapshotKeys.some((name) => existing[name] !== snapshot[name])
  ) {
    throw new DomainError(
      "IDEMPOTENCY_KEY_REUSED",
      "Idempotency key was used for a different request",
    );
  }
  return {
    id: existing.id,
    reference: existing.reference,
    status: existing.status,
    replayed: true,
  };
}

async function assertPreferredDates(
  tx: Executor,
  preferred: string,
  alternative: string | undefined,
  settings: { timezone: string; maxPreferenceDaysAhead: number },
  now: Date,
) {
  const today = localDate(now, settings.timezone);
  const latest = addDays(today, settings.maxPreferenceDaysAhead);
  const hours = await tx.select().from(detailingWorkHours);
  const workHours = hours.map((h) => ({
    weekday: h.weekday,
    closed: h.closed,
    startsAt: h.opensAt,
    endsAt: h.closesAt,
  }));
  const blocked = (await tx.select().from(blockedPeriods)).map((b) => ({
    startsOn: b.startsOn,
    endsOn: b.endsOn,
    fullDay: b.startTime === null,
  }));
  for (const [field, date] of [
    ["preferredDate", preferred],
    ["alternativeDate", alternative],
  ] as const) {
    if (date === undefined) continue;
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || addDays(date, 0) !== date) {
      throw new DomainError("DATE_INVALID", `${field} is not a calendar date`, { field });
    }
    if (date < today || date > latest)
      throw new DomainError("DATE_OUT_OF_RANGE", `${field} is out of range`, { field });
    const problem = preferredDateProblem(date, workHours, blocked);
    if (problem === "closed_day")
      throw new DomainError("DATE_CLOSED", `${field} falls on a closed day`, { field });
    if (problem === "blocked_day")
      throw new DomainError("DATE_BLOCKED", `${field} is blocked`, { field });
  }
}

async function countDailyQuota(
  tx: Executor,
  quota: { subject: string; max: number },
  now: Date,
  timeZone: string,
) {
  const day = localDate(now, timeZone);
  // The row lock of the upsert serialises parallel requests of the same subject.
  const result = await tx.execute<{ count: number }>(sql`
    INSERT INTO app.request_quotas (scope, subject, day, count)
    VALUES ('booking_request', ${quota.subject}, ${day}, 1)
    ON CONFLICT (scope, subject, day) DO UPDATE SET count = app.request_quotas.count + 1
    RETURNING count`);
  const count = Number(result.rows[0]?.count ?? 0);
  if (count > quota.max) {
    throw new DomainError("DAILY_LIMIT_REACHED", "Daily limit of booking requests reached", {
      max: quota.max,
      retryAfterSeconds: secondsUntilLocalMidnight(now, timeZone),
    });
  }
}

/** Seconds until the next calendar day in the business time zone (at least 60). */
function secondsUntilLocalMidnight(now: Date, timeZone: string) {
  const [h, m, s] = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .format(now)
    .split(":")
    .map(Number);
  return Math.max(60, 86_400 - ((h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0)));
}

async function nextReference(tx: Executor, now: Date, timeZone: string) {
  const result = await tx.execute<{ value: string }>(
    sql`SELECT nextval('app.booking_reference_seq')::text AS value`,
  );
  const value = result.rows[0]?.value;
  if (!value) throw new Error("booking_reference_seq returned nothing");
  return `AW-${localDate(now, timeZone).slice(0, 4)}-${value.padStart(5, "0")}`;
}

async function zoneId(tx: Executor, slug: string) {
  const [row] = await tx
    .select({ id: travelZones.id })
    .from(travelZones)
    .where(eq(travelZones.slug, slug));
  if (!row) throw new Error(`Unknown zone ${slug}`);
  return row.id;
}

async function vehicleId(tx: Executor, slug: string) {
  const [row] = await tx
    .select({ id: vehicleCategories.id })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.slug, slug));
  if (!row) throw new Error(`Unknown vehicle ${slug}`);
  return row.id;
}

async function serviceIdsBySlug(tx: Executor) {
  return new Map(
    (await tx.select({ id: services.id, slug: services.slug }).from(services)).map((s) => [
      s.slug,
      s.id,
    ]),
  );
}

function lookup(map: Map<string, string>, key: string) {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Unknown service ${key}`);
  return value;
}

// ---------------------------------------------------------------------------
// Status changes, final price, customer agreement and scheduling (F2.2, completed in F2.4)
//
// Every function runs in one transaction: lock the request (SELECT … FOR UPDATE), check the actor,
// the version and the rule, write the change, the status event and an audit_log row. Nothing is
// half-written. The HTTP-free service layer (services/booking-lifecycle.service.ts) maps an
// authenticated principal to an Actor; these functions check it again against the database.
// ---------------------------------------------------------------------------

export type Actor =
  { type: "staff"; staffMemberId: string } | { type: "customer"; customerId: string };

/** Statuses in which the final price and the customer agreement may still change. */
const priceEditableStatuses: readonly BookingStatus[] = ["requested", "under_review", "accepted"];

type RequestRow = typeof bookingRequests.$inferSelect;

/** A staff actor must be an active staff member at the moment of the action. */
async function assertActor(tx: Executor, actor: Actor) {
  if (actor.type !== "staff") return;
  const [staff] = await tx
    .select({ id: staffMembers.id, active: staffMembers.active })
    .from(staffMembers)
    .where(eq(staffMembers.id, actor.staffMemberId))
    .for("share");
  if (!staff?.active) throw new DomainError("FORBIDDEN", "Not an active staff member");
}

async function lockRequest(tx: Executor, id: string, expectedVersion: number, actor: Actor) {
  await assertActor(tx, actor);
  const [row] = await tx
    .select()
    .from(bookingRequests)
    .where(eq(bookingRequests.id, id))
    .for("update");
  // A customer never learns whether someone else's request exists.
  if (!row || (actor.type === "customer" && row.customerId !== actor.customerId)) {
    throw new DomainError("NOT_FOUND", "Booking request not found");
  }
  if (row.version !== expectedVersion) {
    throw new DomainError("VERSION_CONFLICT", "Booking request was changed by someone else", {
      currentVersion: row.version,
    });
  }
  return row;
}

const actorColumns = (actor: Actor) =>
  actor.type === "staff"
    ? { actor: "staff" as ActorType, staffMemberId: actor.staffMemberId, customerId: null }
    : { actor: "customer" as ActorType, customerId: actor.customerId, staffMemberId: null };

/** One audit_log row per change, in the same transaction. Customer actions name the customer. */
async function audit(
  tx: Executor,
  input: {
    actor: Actor;
    entityId: string;
    /** One of the actions allowed by audit_log_action: status changes are "transition". */
    action: "transition" | "update";
    /** What changed, e.g. "cancel", "final_price"; stored in `after.change`. */
    change: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    requestId?: string | undefined;
  },
) {
  await tx.insert(auditLog).values({
    staffMemberId: input.actor.type === "staff" ? input.actor.staffMemberId : null,
    entity: "booking_request",
    entityId: input.entityId,
    action: input.action,
    before: input.before,
    after: {
      change: input.change,
      ...input.after,
      ...(input.actor.type === "customer"
        ? { actor: "customer", customerId: input.actor.customerId }
        : { actor: "staff" }),
    },
    requestId: input.requestId ?? null,
  });
}

async function recordEvent(
  tx: Executor,
  row: RequestRow,
  to: BookingStatus,
  actor: Actor,
  note: string | null,
) {
  await tx.insert(bookingStatusEvents).values({
    bookingRequestId: row.id,
    fromStatus: row.status,
    toStatus: to,
    note,
    ...actorColumns(actor),
    // The real moment, not the transaction start (now()): two steps in one transaction, such as
    // an atomic reschedule (F3.2), keep their order in the history.
    createdAt: sql`clock_timestamp()`,
  });
}

const trimmed = (value: string | undefined) => value?.trim() || null;

/**
 * Moves a request to another status (not to `confirmed`: use scheduleAndConfirm). Lock, check the
 * actor, the version and the transition rule, update, record the event and the audit row.
 */
export async function transitionBookingRequest(
  db: Executor,
  input: {
    id: string;
    expectedVersion: number;
    to: BookingStatus;
    actor: Actor;
    note?: string;
    now?: Date;
    requestId?: string;
  },
) {
  if (input.to === "confirmed")
    throw new DomainError("USE_SCHEDULE", "Confirm through scheduleAndConfirm");
  const now = input.now ?? new Date();
  const note = trimmed(input.note);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, input.actor);
    if (!canTransition(row.status, input.to, input.actor.type)) {
      throw new DomainError("INVALID_TRANSITION", `Cannot go from ${row.status} to ${input.to}`, {
        from: row.status,
        to: input.to,
      });
    }
    if (input.to === "cancelled" && input.actor.type === "staff" && !note) {
      throw new DomainError("REASON_REQUIRED", "Staff must give a cancellation reason");
    }
    if (input.to === "completed" && (!row.scheduledStartAt || now < row.scheduledStartAt)) {
      throw new DomainError("NOT_STARTED", "An appointment can only be completed after it started");
    }
    // Rescheduling (confirmed → accepted) releases the slot. A cancelled appointment keeps its
    // times for history; the exclusion constraint ignores cancelled rows, so capacity is free.
    const rescheduling = row.status === "confirmed" && input.to === "accepted";
    const [updated] = await tx
      .update(bookingRequests)
      .set({
        status: input.to,
        version: row.version + 1,
        ...(input.to === "cancelled"
          ? { cancelledAt: now, cancelledByActor: input.actor.type, cancellationReason: note }
          : {}),
        ...(rescheduling ? { scheduledStartAt: null, scheduledEndAt: null } : {}),
      })
      .where(and(eq(bookingRequests.id, row.id), eq(bookingRequests.version, row.version)))
      .returning({
        id: bookingRequests.id,
        status: bookingRequests.status,
        version: bookingRequests.version,
      });
    await recordEvent(tx, row, input.to, input.actor, note);
    await audit(tx, {
      actor: input.actor,
      entityId: row.id,
      action: "transition",
      change: input.to === "cancelled" ? "cancel" : rescheduling ? "reschedule" : "status",
      before: {
        status: row.status,
        version: row.version,
        scheduledStartAt: row.scheduledStartAt,
        scheduledEndAt: row.scheduledEndAt,
      },
      after: {
        status: input.to,
        version: row.version + 1,
        note,
        ...(rescheduling ? { scheduledStartAt: null, scheduledEndAt: null } : {}),
      },
      requestId: input.requestId,
    });
    return updated;
  });
}

/**
 * The current catalogue price and rule check of a stored request: the same domain functions as at
 * submission, with today's catalogue. The on-site minimum is not re-checked: once a concrete final
 * price is agreed, the indicative minimum no longer decides.
 */
async function currentPricing(tx: Executor, row: RequestRow, serviceSlugs: string[]) {
  const catalog = await loadCatalog(tx);
  const [vehicle] = await tx
    .select({ slug: vehicleCategories.slug })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.id, row.vehicleCategoryId));
  if (!vehicle) throw new Error("Vehicle category of request not found");
  const zone = row.location === "on_site" ? resolveZone(catalog, row.postcode ?? "") : null;
  const selection = {
    services: serviceSlugs,
    vehicle: vehicle.slug,
    location: row.location,
    zone: zone?.slug ?? null,
    coveredGarage: row.coveredGarage,
  };
  const violations = selectionViolations(catalog, selection).filter(
    (v) => v.code !== "on_site_minimum_not_met",
  );
  return { vehicle: vehicle.slug, violations, basis: priceBasis(quote(catalog, selection)) };
}

async function requestItems(tx: Executor, requestId: string) {
  return tx
    .select()
    .from(bookingRequestItems)
    .where(eq(bookingRequestItems.bookingRequestId, requestId))
    .orderBy(asc(bookingRequestItems.sortOrder));
}

/**
 * Staff set the concrete final price. The server stores the current catalogue price of the request
 * with it (price basis), so a later catalogue change is detected before confirmation.
 *
 * Agreement: `customerAgreedAt` records that the customer agreed to exactly this amount (e.g. by
 * phone). With `null`, an earlier agreement survives only when it was for this same amount; any
 * other amount needs a new agreement. A from-price or price on request is never copied into the
 * final price: staff always enter it.
 */
export async function recordFinalPrice(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    finalPriceCents: number;
    customerAgreedAt: Date | null;
    staffMemberId: string;
    note?: string;
    requestId?: string;
    now?: Date;
  },
) {
  if (!Number.isSafeInteger(input.finalPriceCents) || input.finalPriceCents < 0) {
    throw new DomainError("VALIDATION_FAILED", "Final price must be whole, non-negative cents");
  }
  const now = input.now ?? new Date();
  const actor: Actor = { type: "staff", staffMemberId: input.staffMemberId };
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, actor);
    if (!priceEditableStatuses.includes(row.status)) {
      throw new DomainError("INVALID_STATE", `Final price cannot change in status ${row.status}`);
    }
    const items = await requestItems(tx, row.id);
    const { basis } = await currentPricing(
      tx,
      row,
      items.map((i) => i.serviceSlug),
    );
    const keepAgreement =
      input.customerAgreedAt === null &&
      row.customerAgreedAt !== null &&
      row.customerAgreedPriceCents === input.finalPriceCents;
    const agreedAt = input.customerAgreedAt ?? (keepAgreement ? row.customerAgreedAt : null);
    const [updated] = await tx
      .update(bookingRequests)
      .set({
        finalPriceCents: input.finalPriceCents,
        finalPriceSetAt: now,
        finalPriceBasis: basis,
        customerAgreedAt: agreedAt,
        customerAgreedPriceCents: agreedAt ? input.finalPriceCents : null,
        version: row.version + 1,
      })
      .where(eq(bookingRequests.id, row.id))
      .returning({ id: bookingRequests.id, version: bookingRequests.version });
    await audit(tx, {
      actor,
      entityId: row.id,
      action: "update",
      change: "final_price",
      before: {
        finalPriceCents: row.finalPriceCents,
        finalPriceBasis: row.finalPriceBasis,
        customerAgreedAt: row.customerAgreedAt,
        customerAgreedPriceCents: row.customerAgreedPriceCents,
      },
      after: {
        finalPriceCents: input.finalPriceCents,
        finalPriceBasis: basis,
        customerAgreedAt: agreedAt,
        customerAgreedPriceCents: agreedAt ? input.finalPriceCents : null,
        note: trimmed(input.note),
      },
      requestId: input.requestId,
    });
    return updated;
  });
}

/**
 * The customer agrees to the final price. `agreedPriceCents` is the amount the customer was shown:
 * if staff changed the final price in the meantime, nothing is stored (FINAL_PRICE_CHANGED), so an
 * agreement always refers to the current amount. A customer agrees on their own request; staff may
 * record an agreement given by phone or e-mail, with a note saying how.
 */
export async function recordCustomerAgreement(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    agreedPriceCents: number;
    actor: Actor;
    note?: string;
    requestId?: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const note = trimmed(input.note);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, input.actor);
    if (!priceEditableStatuses.includes(row.status)) {
      throw new DomainError("INVALID_STATE", `Agreement cannot change in status ${row.status}`);
    }
    if (row.finalPriceCents === null) {
      throw new DomainError("FINAL_PRICE_MISSING", "There is no final price to agree to yet");
    }
    if (input.agreedPriceCents !== row.finalPriceCents) {
      throw new DomainError("FINAL_PRICE_CHANGED", "The final price changed", {
        finalPriceCents: row.finalPriceCents,
      });
    }
    if (input.actor.type === "staff" && !note) {
      throw new DomainError("NOTE_REQUIRED", "Say how the customer agreed (phone, e-mail, …)");
    }
    const [updated] = await tx
      .update(bookingRequests)
      .set({
        customerAgreedAt: now,
        customerAgreedPriceCents: row.finalPriceCents,
        version: row.version + 1,
      })
      .where(eq(bookingRequests.id, row.id))
      .returning({ id: bookingRequests.id, version: bookingRequests.version });
    await audit(tx, {
      actor: input.actor,
      entityId: row.id,
      action: "update",
      change: "customer_agreement",
      before: {
        customerAgreedAt: row.customerAgreedAt,
        customerAgreedPriceCents: row.customerAgreedPriceCents,
      },
      after: { customerAgreedAt: now, customerAgreedPriceCents: row.finalPriceCents, note },
      requestId: input.requestId,
    });
    return updated;
  });
}

/** Re-exported for the admin API; defined once with the availability engine. */
export { blockedRange };

/** Wall-clock date and time of a moment in a time zone. */
export function localMoment(moment: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(moment)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    time: `${parts["hour"]}:${parts["minute"]}:${parts["second"]}`,
  };
}

/**
 * accepted → confirmed with a concrete time slot. All of these hold, or nothing changes:
 * 1. the selected treatments are still valid with today's catalogue;
 * 2. the current price is calculated again and equals the basis of the final price;
 * 3. a concrete final price exists, 4. the customer agreed to exactly that amount;
 * 5. every treatment has a configured duration (end = start + sum);
 * 6. the slot lies in the future, 7. within the detailing work hours of its day;
 * 8. it does not touch a blocked period or another confirmed appointment (one team, on site or
 *    not). The exclusion constraint stays the last line of defence under concurrency.
 */
export async function scheduleAndConfirm(
  db: Executor,
  input: {
    id: string;
    expectedVersion: number;
    startAt: Date;
    staffMemberId: string;
    note?: string;
    now?: Date;
    requestId?: string;
  },
) {
  const now = input.now ?? new Date();
  if (Number.isNaN(input.startAt.getTime())) {
    throw new DomainError("VALIDATION_FAILED", "startAt is not a valid moment");
  }
  try {
    return await db.transaction(async (tx) => {
      // Serialises scheduling so that the calendar checks and the update see the same state.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('app.booking_schedule'))`);
      const actor: Actor = { type: "staff", staffMemberId: input.staffMemberId };
      const row = await lockRequest(tx, input.id, input.expectedVersion, actor);
      if (!canTransition(row.status, "confirmed", "staff")) {
        throw new DomainError(
          "INVALID_TRANSITION",
          `Cannot confirm a request in status ${row.status}`,
          { from: row.status, to: "confirmed" },
        );
      }
      const items = await requestItems(tx, row.id);
      const slugs = items.map((i) => i.serviceSlug);
      const current = await currentPricing(tx, row, slugs);
      if (current.violations.length > 0) {
        throw new DomainError(
          "SELECTION_INVALID",
          "The selection no longer matches the catalogue",
          current.violations,
        );
      }
      const entries = await loadDurationEntries(tx);
      const total = totalDuration(entries, slugs, current.vehicle, row.location);
      const problems = confirmationProblems({
        missingDurations: total.missing,
        finalPriceCents: row.finalPriceCents,
        customerAgreedAt: row.customerAgreedAt,
        customerAgreedPriceCents: row.customerAgreedPriceCents,
        startAt: input.startAt,
        now,
      });
      if (problems.length > 0) {
        const code = problems.some((p) => p.code === "duration_not_configured")
          ? "DURATION_NOT_CONFIGURED"
          : "CONFIRMATION_BLOCKED";
        throw new DomainError(code, "Request cannot be confirmed yet", problems);
      }
      if (!samePriceBasis(row.finalPriceBasis as PriceBasis | null, current.basis)) {
        throw new DomainError(
          "PRICE_REVIEW_REQUIRED",
          "The catalogue price changed since the final price was set",
          { finalPriceBasis: row.finalPriceBasis, currentBasis: current.basis },
        );
      }
      const minutes = total.minutes ?? 0;
      const endAt = scheduledEnd(input.startAt, minutes);

      const [settings] = await tx.select().from(businessSettings).where(eq(businessSettings.id, 1));
      const timeZone = settings?.timezone ?? "Europe/Brussels";
      const workHours = (await tx.select().from(detailingWorkHours)).map((h) => ({
        weekday: h.weekday,
        closed: h.closed,
        startsAt: h.opensAt,
        endsAt: h.closesAt,
      }));
      const windowProblem = scheduleWindowProblem(
        localMoment(input.startAt, timeZone),
        localMoment(endAt, timeZone),
        workHours,
        minutes,
      );
      if (windowProblem === "closed_day")
        throw new DomainError("SCHEDULE_CLOSED_DAY", "Detailing is closed on that day");
      if (windowProblem === "work_hours_not_configured")
        throw new DomainError(
          "WORK_HOURS_NOT_CONFIGURED",
          "No detailing work hours are configured for that day",
          { weekday: isoWeekday(localMoment(input.startAt, timeZone).date) },
        );
      if (windowProblem === "exceeds_work_day")
        throw new DomainError(
          "DURATION_EXCEEDS_WORK_DAY",
          "The treatment takes longer than the detailing work hours of that day",
          { totalDurationMinutes: minutes },
        );
      if (windowProblem === "outside_work_hours")
        throw new DomainError(
          "SCHEDULE_OUTSIDE_WORK_HOURS",
          "The appointment does not fit within the detailing work hours of that day",
        );

      const blocked = await tx.execute(sql`
        SELECT 1 FROM app.blocked_periods b
        WHERE ${blockedRange(timeZone)}
              && tstzrange(${input.startAt.toISOString()}::timestamptz, ${endAt.toISOString()}::timestamptz, '[)')
        LIMIT 1`);
      if (blocked.rows.length > 0)
        throw new DomainError("SCHEDULE_BLOCKED", "The slot overlaps a blocked period");

      // Explicit check for a clear error; the exclusion constraint enforces it again. F4.16: every
      // active slot counts, also a request's reserved start time (never this request's own).
      const overlapping = await tx.execute<{ reference: string }>(sql`
        SELECT reference FROM app.booking_requests
        WHERE status <> 'cancelled' AND scheduled_start_at IS NOT NULL AND id <> ${row.id}
          AND tstzrange(scheduled_start_at, scheduled_end_at, '[)')
              && tstzrange(${input.startAt.toISOString()}::timestamptz, ${endAt.toISOString()}::timestamptz, '[)')
        LIMIT 1`);
      if (overlapping.rows.length > 0) {
        throw new DomainError(
          "SCHEDULE_CONFLICT",
          "The slot overlaps another appointment or reserved request",
          { reference: overlapping.rows[0]?.reference },
        );
      }

      // F4.17: the move from the previous and to the next appointment at another place must
      // leave the owner's travel buffer (the stored service-address snapshot decides the place).
      await assertTravelBuffer(tx, {
        excludeId: row.id,
        startAt: input.startAt,
        endAt,
        location: row.location,
        address: { street: row.street, postcode: row.postcode, city: row.city },
      });

      for (const item of items) {
        const resolved = resolveDuration(entries, item.serviceSlug, current.vehicle, row.location);
        await tx
          .update(bookingRequestItems)
          .set({ durationMinutes: resolved?.minutes ?? null })
          .where(eq(bookingRequestItems.id, item.id));
      }
      const [updated] = await tx
        .update(bookingRequests)
        .set({
          status: "confirmed",
          scheduledStartAt: input.startAt,
          scheduledEndAt: endAt,
          totalDurationMinutes: minutes,
          version: row.version + 1,
        })
        .where(eq(bookingRequests.id, row.id))
        .returning({
          id: bookingRequests.id,
          status: bookingRequests.status,
          version: bookingRequests.version,
          scheduledEndAt: bookingRequests.scheduledEndAt,
        });
      const note = trimmed(input.note);
      await recordEvent(tx, row, "confirmed", actor, note);
      await audit(tx, {
        actor,
        entityId: row.id,
        action: "transition",
        change: "schedule_confirm",
        before: { status: row.status, version: row.version },
        after: {
          status: "confirmed",
          version: row.version + 1,
          scheduledStartAt: input.startAt,
          scheduledEndAt: endAt,
          totalDurationMinutes: minutes,
          finalPriceCents: row.finalPriceCents,
          note,
        },
        requestId: input.requestId,
      });
      return updated;
    });
  } catch (error) {
    if (sqlState(error) === EXCLUSION_VIOLATION) {
      throw new DomainError("SCHEDULE_CONFLICT", "The slot overlaps another confirmed appointment");
    }
    throw error;
  }
}

/**
 * Staff replace the internal note of a request (F3.2). The note is never shown to the customer and
 * is not part of the snapshot. The audit row records that the note changed and its length, never
 * its text: notes can hold personal details.
 */
export async function updateAdminNotes(
  db: Database,
  input: {
    id: string;
    expectedVersion: number;
    adminNotes: string | null;
    staffMemberId: string;
    requestId?: string;
  },
) {
  const actor: Actor = { type: "staff", staffMemberId: input.staffMemberId };
  const notes = input.adminNotes?.trim() || null;
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, input.id, input.expectedVersion, actor);
    const [updated] = await tx
      .update(bookingRequests)
      .set({ adminNotes: notes, version: row.version + 1 })
      .where(eq(bookingRequests.id, row.id))
      .returning({ id: bookingRequests.id, version: bookingRequests.version });
    await audit(tx, {
      actor,
      entityId: row.id,
      action: "update",
      change: "admin_notes",
      before: { version: row.version, adminNotesLength: row.adminNotes?.length ?? 0 },
      after: { version: row.version + 1, adminNotesLength: notes?.length ?? 0 },
      requestId: input.requestId,
    });
    return updated;
  });
}

/** A request with its items and full status history (oldest first). */
export async function getBookingRequest(db: Executor, id: string) {
  const [request] = await db.select().from(bookingRequests).where(eq(bookingRequests.id, id));
  if (!request) return null;
  const items = await db
    .select()
    .from(bookingRequestItems)
    .where(eq(bookingRequestItems.bookingRequestId, id))
    .orderBy(asc(bookingRequestItems.sortOrder));
  const events = await db
    .select()
    .from(bookingStatusEvents)
    .where(eq(bookingStatusEvents.bookingRequestId, id))
    .orderBy(asc(bookingStatusEvents.createdAt), asc(bookingStatusEvents.id));
  return { request, items, events };
}
