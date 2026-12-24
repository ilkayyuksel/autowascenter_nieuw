/**
 * The one availability engine (F4.16). Everything a customer can book is calculated here from
 * PostgreSQL, with the pure rules of packages/domain:
 * - the detailing work hours (never the carwash opening hours) and the slot interval setting;
 * - the total duration of every selected treatment for this vehicle and location, only from the
 *   durations the owner configured (no defaults: a missing duration means no slots);
 * - every active slot (requested, under review, accepted, confirmed, completed) and every blocked
 *   period, for the one team that works in the Detailcenter and on site alike.
 * F4.17: the owner's fixed travel buffer between consecutive appointments at different physical
 *   places (Detailcenter, or another on-site address from the booking's own snapshot). NULL =
 *   not configured: on-site start times are not offered, and in the Detailcenter only starts that
 *   need no move are offered. No other buffer, lead time or travel calculation exists.
 * The public availability route and the reservation in createBookingRequest both use this file,
 * so the start times a customer sees are exactly the ones the server accepts.
 */
import { eq, sql } from "drizzle-orm";
import {
  addCalendarDays,
  dayAvailability,
  isValidSlotInterval,
  isValidTravelBuffer,
  resolveZone,
  selectionViolations,
  serviceAddressKey,
  neighbours,
  slotProblem,
  totalDuration,
  travelBufferConflicts,
  travelProblem,
  zonedParts,
  zonedTimeToUtc,
  type BusyPeriod,
  type Catalog,
  type LocationType,
  type PhysicalLocation,
  type ScheduledVisit,
  type Slot,
  type WorkHoursDay,
} from "../../../packages/domain/src/index.ts";
import type { Executor } from "../db/client.ts";
import { businessSettings, detailingWorkHours } from "../db/schema/index.ts";
import { loadCatalog, loadDurationEntries } from "./catalog.ts";
import { DomainError } from "./errors.ts";

/**
 * The moments a blocked period (alias `b`) covers, as a half-open range in the business time zone:
 * whole days from the start of `starts_on` to the end of `ends_on`, or from `starts_on start_time`
 * to `ends_on end_time`. Used by availability, scheduling and the admin API (blocks vs. slots).
 */
export const blockedRange = (timeZone: string) => sql`tstzrange(
  (b.starts_on + coalesce(b.start_time, time '00:00')) AT TIME ZONE ${timeZone},
  CASE WHEN b.end_time IS NULL
       THEN (b.ends_on + 1)::timestamp AT TIME ZONE ${timeZone}
       ELSE (b.ends_on + b.end_time) AT TIME ZONE ${timeZone} END,
  '[)')`;

/** At most this many calendar days per availability request. */
export const MAX_AVAILABILITY_DAYS = 62;

export type PlanningStatus =
  | "available"
  | "duration_not_configured"
  | "slot_interval_not_configured"
  | "work_hours_not_configured"
  | "travel_buffer_not_configured";

export interface PlanningSelection {
  services: string[];
  vehicle: string;
  location: LocationType;
  postcode?: string | undefined;
  coveredGarage: boolean | null;
}

/** F4.17: the on-site service address of a candidate (street with number, city); optional. */
export interface PlanningAddress {
  street?: string | null | undefined;
  city?: string | null | undefined;
}

export interface PlanningConfig {
  timezone: string;
  workHours: WorkHoursDay[];
  slotIntervalMinutes: number | null;
  /** F4.17: null = not configured; 0 = explicitly no buffer. */
  travelBufferMinutes: number | null;
  maxDaysAhead: number;
}

/** Work hours, slot interval, time zone and booking horizon as configured now. */
export async function loadPlanningConfig(tx: Executor): Promise<PlanningConfig> {
  const [settings] = await tx.select().from(businessSettings).where(eq(businessSettings.id, 1));
  if (!settings) throw new Error("business_settings is empty: run the catalogue seed first");
  const workHours = (await tx.select().from(detailingWorkHours)).map((h) => ({
    weekday: h.weekday,
    closed: h.closed,
    startsAt: h.opensAt,
    endsAt: h.closesAt,
  }));
  return {
    timezone: settings.timezone,
    workHours,
    slotIntervalMinutes: settings.slotIntervalMinutes,
    travelBufferMinutes:
      settings.travelBufferMinutes !== null && isValidTravelBuffer(settings.travelBufferMinutes)
        ? settings.travelBufferMinutes
        : null,
    maxDaysAhead: settings.maxPreferenceDaysAhead,
  };
}

/**
 * Validates the selection exactly like a booking request (vehicle, zone, combination rules) and
 * resolves its total duration. Throws the same domain errors as createBookingRequest.
 */
export function resolveSelection(
  catalog: Catalog,
  entries: Parameters<typeof totalDuration>[0],
  selection: PlanningSelection,
) {
  const services = [...new Set(selection.services)].sort();
  const vehicle = catalog.vehicles.find((v) => v.slug === selection.vehicle);
  if (!vehicle)
    throw new DomainError("UNKNOWN_VEHICLE", `Unknown vehicle category ${selection.vehicle}`);
  const onSite = selection.location === "on_site";
  const zone = onSite ? resolveZone(catalog, selection.postcode ?? "") : null;
  if (onSite && !zone) {
    throw new DomainError("OUTSIDE_SERVICE_AREA", "No travel zone for this postcode", {
      postcode: selection.postcode,
    });
  }
  const violations = selectionViolations(catalog, {
    services,
    vehicle: vehicle.slug,
    location: selection.location,
    zone: zone?.slug ?? null,
    coveredGarage: selection.coveredGarage,
  });
  if (violations.length > 0)
    throw new DomainError("SELECTION_INVALID", "Selection breaks a rule", violations);
  return {
    services,
    vehicle,
    zone,
    duration: totalDuration(entries, services, vehicle.slug, selection.location),
  };
}

/** Why no slot can be calculated, or "available" when everything needed is configured. */
export function planningStatus(
  config: PlanningConfig,
  duration: { minutes: number | null; missing: string[] },
  location: LocationType,
): PlanningStatus {
  if (duration.minutes === null) return "duration_not_configured";
  if (config.slotIntervalMinutes === null || !isValidSlotInterval(config.slotIntervalMinutes))
    return "slot_interval_not_configured";
  const anyOpen = config.workHours.some((d) => !d.closed && d.startsAt && d.endsAt);
  if (!anyOpen) return "work_hours_not_configured";
  // F4.17: an on-site appointment always needs a move from or to another place (at least the
  // Detailcenter); without the owner's buffer its feasibility cannot be shown.
  if (location === "on_site" && config.travelBufferMinutes === null)
    return "travel_buffer_not_configured";
  return "available";
}

/**
 * Who asks (F4.17). The public booking flow compares on-site addresses only with appointments of
 * the same customer: otherwise the start times offered for a typed address would reveal whether
 * someone else has an appointment there. Another customer's on-site appointment then counts as a
 * different place (the conservative choice). Staff paths compare every address.
 */
export type PlanningViewer = { kind: "public"; customerId: string | null } | { kind: "staff" };

/** The physical place of a candidate or a stored booking (its own snapshot, never a profile). */
export function physicalLocation(
  location: LocationType,
  address: { street?: string | null; postcode?: string | null; city?: string | null },
): PhysicalLocation {
  if (location !== "on_site") return { kind: "detailcenter" };
  return {
    kind: "on_site",
    addressKey: serviceAddressKey({
      street: address.street ?? null,
      postcode: address.postcode ?? null,
      city: address.city ?? null,
    }),
  };
}

export interface CalendarVisit extends ScheduledVisit {
  id: string;
  reference: string;
}

/**
 * Every period in which the team is not free, overlapping [from, to): active slots of requests and
 * appointments (not cancelled), and blocked periods with the same range expression as the admin
 * agenda and scheduleAndConfirm. `visits` are the active slots with their physical place, from the
 * booking's own service-address snapshot (never the billing address, never the current profile).
 * Nothing about a booking leaves this module through the public API.
 */
export async function loadCalendar(
  tx: Executor,
  from: Date,
  to: Date,
  timeZone: string,
  viewer: PlanningViewer,
  options: { excludeId?: string } = {},
): Promise<{ busy: BusyPeriod[]; visits: CalendarVisit[] }> {
  const range = sql`tstzrange(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz, '[)')`;
  const visitRows = await tx.execute<{
    id: string;
    reference: string;
    customer_id: string | null;
    location: LocationType;
    street: string | null;
    postcode: string | null;
    city: string | null;
    starts: Date | string;
    ends: Date | string;
  }>(sql`
    SELECT id, reference, customer_id, location, street, postcode, city,
           scheduled_start_at AS starts, scheduled_end_at AS ends
    FROM app.booking_requests
    WHERE status <> 'cancelled' AND scheduled_start_at IS NOT NULL
      AND tstzrange(scheduled_start_at, scheduled_end_at, '[)') && ${range}
      ${options.excludeId ? sql`AND id <> ${options.excludeId}` : sql``}`);
  const blockRows = await tx.execute<{ starts: Date | string; ends: Date | string }>(sql`
    SELECT lower(x.r) AS starts, upper(x.r) AS ends
    FROM (SELECT ${blockedRange(timeZone)} AS r FROM app.blocked_periods b) x
    WHERE x.r && ${range}`);
  const visits = visitRows.rows.map((row) => {
    const comparable =
      viewer.kind === "staff" ||
      (viewer.customerId !== null && row.customer_id === viewer.customerId);
    const location = physicalLocation(row.location, comparable ? row : {});
    return {
      id: row.id,
      reference: row.reference,
      start: new Date(row.starts).getTime(),
      end: new Date(row.ends).getTime(),
      location,
    };
  });
  const blocks = blockRows.rows.map((row) => ({
    start: new Date(row.starts).getTime(),
    end: new Date(row.ends).getTime(),
  }));
  return {
    busy: [...visits.map(({ start, end }) => ({ start, end })), ...blocks],
    visits,
  };
}

/** First and last bookable calendar date: today up to the configured horizon. */
export function bookingWindow(config: PlanningConfig, now: Date) {
  const today = zonedParts(now.getTime(), config.timezone).date;
  return { today, latest: addCalendarDays(today, config.maxDaysAhead) };
}

/** The moment local midnight of `date` begins (a safe outer bound for one calendar day). */
const dayStart = (date: string, timeZone: string) =>
  new Date(zonedTimeToUtc(date, 0, timeZone) ?? Date.parse(`${date}T00:00:00Z`));

export interface AvailabilityResult {
  status: PlanningStatus;
  timezone: string;
  /** Total duration of the selection in minutes; null when a duration is missing. */
  durationMinutes: number | null;
  slotIntervalMinutes: number | null;
  /** F4.17: the owner's travel buffer (null = not configured, 0 = none). */
  travelBufferMinutes: number | null;
  /** Selected services without a configured duration (codes from the public catalogue). */
  missingServices: string[];
  /** The calendar range that was evaluated (clamped to today … the booking horizon). */
  from: string;
  to: string;
  /** Last date that can be booked at all. */
  latestDate: string;
  /** Only dates with at least one free start time. */
  dates: { date: string; slots: Slot[] }[];
}

/**
 * Free start times for a selection between two calendar dates (inclusive) in the business time
 * zone. Read-only; may run outside a transaction.
 */
export async function computeAvailability(
  db: Executor,
  query: PlanningSelection & PlanningAddress & { from: string; to: string },
  now: Date = new Date(),
  viewer: PlanningViewer = { kind: "public", customerId: null },
): Promise<AvailabilityResult> {
  if (query.from > query.to)
    throw new DomainError("AVAILABILITY_RANGE", "from lies after to", { field: "to" });
  if (addCalendarDays(query.from, MAX_AVAILABILITY_DAYS - 1) < query.to)
    throw new DomainError("AVAILABILITY_RANGE", "Range too long", { field: "to" });
  const catalog = await loadCatalog(db);
  const entries = await loadDurationEntries(db);
  const config = await loadPlanningConfig(db);
  const resolved = resolveSelection(catalog, entries, query);
  const status = planningStatus(config, resolved.duration, query.location);
  const { today, latest } = bookingWindow(config, now);
  const from = query.from < today ? today : query.from;
  const to = query.to > latest ? latest : query.to;
  const base = {
    status,
    timezone: config.timezone,
    durationMinutes: resolved.duration.minutes,
    slotIntervalMinutes: config.slotIntervalMinutes,
    travelBufferMinutes: config.travelBufferMinutes,
    missingServices: resolved.duration.missing,
    from,
    to,
    latestDate: latest,
    dates: [] as AvailabilityResult["dates"],
  };
  if (status !== "available" || from > to) return base;

  // One day either side: every neighbour that can matter (a buffer is at most 240 minutes).
  const { busy, visits } = await loadCalendar(
    db,
    dayStart(addCalendarDays(from, -1), config.timezone),
    dayStart(addCalendarDays(to, 2), config.timezone),
    config.timezone,
    viewer,
  );
  const location = physicalLocation(query.location, {
    street: query.street ?? null,
    postcode: query.postcode ?? null,
    city: query.city ?? null,
  });
  for (let date = from; date <= to; date = addCalendarDays(date, 1)) {
    const day = dayAvailability({
      date,
      workHours: config.workHours,
      durationMinutes: resolved.duration.minutes!,
      intervalMinutes: config.slotIntervalMinutes!,
      busy,
      notBefore: now.getTime(),
      timeZone: config.timezone,
      travel: { location, visits, bufferMinutes: config.travelBufferMinutes },
    });
    if (day.slots.length > 0) base.dates.push({ date, slots: day.slots });
  }
  return base;
}

/**
 * Inside the booking transaction, after the scheduling lock: the chosen start must still be one
 * of the offered start times for this exact selection. Recalculates the duration and reads the
 * current calendar; returns the slot to store. Throws PLANNING_UNAVAILABLE when configuration is
 * missing, TRAVEL_BUFFER_CONFLICT when the move from the previous or to the next appointment at
 * another place no longer fits (F4.17) and SLOT_UNAVAILABLE for any other reason (taken meanwhile,
 * blocked, outside the hours, off the grid, in the past or beyond the horizon). The exclusion
 * constraint checks overlap again; the travel buffer relies on the scheduling lock, which every
 * path that places or moves a slot takes first.
 */
export async function verifySlot(
  tx: Executor,
  input: {
    startAt: Date;
    duration: { minutes: number | null; missing: string[] };
    now: Date;
    location: LocationType;
    address: { street: string | null; postcode: string | null; city: string | null };
    viewer: PlanningViewer;
  },
) {
  const config = await loadPlanningConfig(tx);
  const status = planningStatus(config, input.duration, input.location);
  if (status !== "available") {
    throw new DomainError("PLANNING_UNAVAILABLE", "Online planning is not possible", {
      status,
      missingServices: input.duration.missing,
    });
  }
  const minutes = input.duration.minutes!;
  const { today, latest } = bookingWindow(config, input.now);
  const date = zonedParts(input.startAt.getTime(), config.timezone).date;
  if (Number.isNaN(input.startAt.getTime()) || date < today || date > latest)
    throw new DomainError("SLOT_UNAVAILABLE", "The chosen start time is not available");
  const { busy, visits } = await loadCalendar(
    tx,
    dayStart(addCalendarDays(date, -1), config.timezone),
    dayStart(addCalendarDays(date, 2), config.timezone),
    config.timezone,
    input.viewer,
  );
  const problem = slotProblem(input.startAt, {
    workHours: config.workHours,
    durationMinutes: minutes,
    intervalMinutes: config.slotIntervalMinutes!,
    busy,
    notBefore: input.now.getTime(),
    timeZone: config.timezone,
    travel: {
      location: physicalLocation(input.location, input.address),
      visits,
      bufferMinutes: config.travelBufferMinutes,
    },
  });
  // Never anything about the neighbouring booking: the public route only learns it is not free.
  if (problem === "travel_buffer")
    throw new DomainError("TRAVEL_BUFFER_CONFLICT", "Not enough travel time to a neighbour");
  if (problem) throw new DomainError("SLOT_UNAVAILABLE", "The chosen start time is not available");
  return {
    startAt: input.startAt,
    endAt: new Date(input.startAt.getTime() + minutes * 60_000),
    durationMinutes: minutes,
    date,
    timezone: config.timezone,
  };
}

/**
 * F4.17, for staff paths that place a slot (scheduleAndConfirm), after the scheduling lock: the
 * move from the previous and to the next active appointment must leave the configured travel
 * buffer. All addresses are compared (staff see every booking). Without a configured buffer staff
 * plan the move themselves; the owner's later choice of a buffer is checked against the whole
 * planning (travelBufferSettingConflicts). `excludeId` is the request being placed.
 */
export async function assertTravelBuffer(
  tx: Executor,
  input: {
    excludeId: string;
    startAt: Date;
    endAt: Date;
    location: LocationType;
    address: { street: string | null; postcode: string | null; city: string | null };
  },
) {
  const config = await loadPlanningConfig(tx);
  if (config.travelBufferMinutes === null) return;
  const { visits } = await loadCalendar(
    tx,
    new Date(input.startAt.getTime() - 86_400_000),
    new Date(input.endAt.getTime() + 86_400_000),
    config.timezone,
    { kind: "staff" },
    { excludeId: input.excludeId },
  );
  const candidate = {
    start: input.startAt.getTime(),
    end: input.endAt.getTime(),
    location: physicalLocation(input.location, input.address),
  };
  const problem = travelProblem(candidate, visits, config.travelBufferMinutes);
  if (!problem) return;
  const { previous, next } = neighbours(candidate, visits);
  const other = (problem.side === "before" ? previous : next) as CalendarVisit | null;
  throw new DomainError("TRAVEL_BUFFER_CONFLICT", "Not enough travel time to a neighbour", {
    reference: other?.reference,
    side: problem.side,
    gapMinutes: problem.gapMinutes,
    requiredMinutes: problem.requiredMinutes,
  });
}

/**
 * F4.17: every pair of consecutive active appointments (in time order, both at least partly in
 * the future) whose places differ and whose gap is shorter than `bufferMinutes`. Staff view: all
 * addresses are compared. Used before the owner saves a new buffer and by the agenda.
 */
export async function travelBufferSettingConflicts(
  tx: Executor,
  bufferMinutes: number,
  now: Date,
  timeZone: string,
) {
  const result = await tx.execute<{
    id: string;
    reference: string;
    customer_id: string | null;
    location: LocationType;
    street: string | null;
    postcode: string | null;
    city: string | null;
    starts: Date | string;
    ends: Date | string;
  }>(sql`
    SELECT id, reference, customer_id, location, street, postcode, city,
           scheduled_start_at AS starts, scheduled_end_at AS ends
    FROM app.booking_requests
    WHERE status <> 'cancelled' AND scheduled_start_at IS NOT NULL
      AND scheduled_end_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz
    ORDER BY scheduled_start_at`);
  const visits = result.rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    start: new Date(row.starts).getTime(),
    end: new Date(row.ends).getTime(),
    location: physicalLocation(row.location, row),
  }));
  return travelBufferConflicts(visits, bufferMinutes, now.getTime()).map((c) => ({
    earlier: {
      reference: c.earlier.reference,
      endAt: new Date(c.earlier.end).toISOString(),
      location: c.earlier.location.kind,
    },
    later: {
      reference: c.later.reference,
      startAt: new Date(c.later.start).toISOString(),
      location: c.later.location.kind,
    },
    date: zonedParts(c.later.start, timeZone).date,
    gapMinutes: c.gapMinutes,
    requiredMinutes: bufferMinutes,
    missingMinutes: c.missingMinutes,
  }));
}
