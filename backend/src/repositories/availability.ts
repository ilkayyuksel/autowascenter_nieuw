/**
 * The one availability engine (F4.16). Everything a customer can book is calculated here from
 * PostgreSQL, with the pure rules of packages/domain:
 * - the detailing work hours (never the carwash opening hours) and the slot interval setting;
 * - the total duration of every selected treatment for this vehicle and location, only from the
 *   durations the owner configured (no defaults: a missing duration means no slots);
 * - every active slot (requested, under review, accepted, confirmed, completed) and every blocked
 *   period, for the one team that works in the Detailcenter and on site alike.
 * There are no travel times or buffers: none are configured (docs/BOOKING_DOMAIN_RULES.md §F4.16).
 * The public availability route and the reservation in createBookingRequest both use this file,
 * so the start times a customer sees are exactly the ones the server accepts.
 */
import { eq, sql } from "drizzle-orm";
import {
  addCalendarDays,
  dayAvailability,
  isAvailableStart,
  isValidSlotInterval,
  resolveZone,
  selectionViolations,
  totalDuration,
  zonedParts,
  zonedTimeToUtc,
  type BusyPeriod,
  type Catalog,
  type LocationType,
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
  | "work_hours_not_configured";

export interface PlanningSelection {
  services: string[];
  vehicle: string;
  location: LocationType;
  postcode?: string | undefined;
  coveredGarage: boolean | null;
}

export interface PlanningConfig {
  timezone: string;
  workHours: WorkHoursDay[];
  slotIntervalMinutes: number | null;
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
): PlanningStatus {
  if (duration.minutes === null) return "duration_not_configured";
  if (config.slotIntervalMinutes === null || !isValidSlotInterval(config.slotIntervalMinutes))
    return "slot_interval_not_configured";
  const anyOpen = config.workHours.some((d) => !d.closed && d.startsAt && d.endsAt);
  if (!anyOpen) return "work_hours_not_configured";
  return "available";
}

/**
 * Every period in which the team is not free, overlapping [from, to): active slots of requests and
 * appointments (not cancelled), and blocked periods with the same range expression as the admin
 * agenda and scheduleAndConfirm. Only start and end leave the database: no reference, no name.
 */
export async function busyPeriods(
  tx: Executor,
  from: Date,
  to: Date,
  timeZone: string,
): Promise<BusyPeriod[]> {
  const result = await tx.execute<{ starts: Date | string; ends: Date | string }>(sql`
    SELECT lower(x.r) AS starts, upper(x.r) AS ends FROM (
      SELECT tstzrange(scheduled_start_at, scheduled_end_at, '[)') AS r
      FROM app.booking_requests
      WHERE status <> 'cancelled' AND scheduled_start_at IS NOT NULL
      UNION ALL
      SELECT ${blockedRange(timeZone)} AS r FROM app.blocked_periods b
    ) x
    WHERE x.r && tstzrange(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz, '[)')`);
  return result.rows.map((row) => ({
    start: new Date(row.starts).getTime(),
    end: new Date(row.ends).getTime(),
  }));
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
  query: PlanningSelection & { from: string; to: string },
  now: Date = new Date(),
): Promise<AvailabilityResult> {
  if (query.from > query.to)
    throw new DomainError("AVAILABILITY_RANGE", "from lies after to", { field: "to" });
  if (addCalendarDays(query.from, MAX_AVAILABILITY_DAYS - 1) < query.to)
    throw new DomainError("AVAILABILITY_RANGE", "Range too long", { field: "to" });
  const catalog = await loadCatalog(db);
  const entries = await loadDurationEntries(db);
  const config = await loadPlanningConfig(db);
  const resolved = resolveSelection(catalog, entries, query);
  const status = planningStatus(config, resolved.duration);
  const { today, latest } = bookingWindow(config, now);
  const from = query.from < today ? today : query.from;
  const to = query.to > latest ? latest : query.to;
  const base = {
    status,
    timezone: config.timezone,
    durationMinutes: resolved.duration.minutes,
    slotIntervalMinutes: config.slotIntervalMinutes,
    missingServices: resolved.duration.missing,
    from,
    to,
    latestDate: latest,
    dates: [] as AvailabilityResult["dates"],
  };
  if (status !== "available" || from > to) return base;

  const busy = await busyPeriods(
    db,
    dayStart(addCalendarDays(from, -1), config.timezone),
    dayStart(addCalendarDays(to, 2), config.timezone),
    config.timezone,
  );
  for (let date = from; date <= to; date = addCalendarDays(date, 1)) {
    const day = dayAvailability({
      date,
      workHours: config.workHours,
      durationMinutes: resolved.duration.minutes!,
      intervalMinutes: config.slotIntervalMinutes!,
      busy,
      notBefore: now.getTime(),
      timeZone: config.timezone,
    });
    if (day.slots.length > 0) base.dates.push({ date, slots: day.slots });
  }
  return base;
}

/**
 * Inside the booking transaction, after the scheduling lock: the chosen start must still be one
 * of the offered start times for this exact selection. Recalculates the duration and reads the
 * current calendar; returns the slot to store. Throws PLANNING_UNAVAILABLE when configuration is
 * missing and SLOT_UNAVAILABLE for any other reason (taken meanwhile, blocked, outside the hours,
 * off the grid, in the past or beyond the horizon). The exclusion constraint checks again.
 */
export async function verifySlot(
  tx: Executor,
  input: {
    startAt: Date;
    duration: { minutes: number | null; missing: string[] };
    now: Date;
  },
) {
  const config = await loadPlanningConfig(tx);
  const status = planningStatus(config, input.duration);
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
  const busy = await busyPeriods(
    tx,
    dayStart(addCalendarDays(date, -1), config.timezone),
    dayStart(addCalendarDays(date, 2), config.timezone),
    config.timezone,
  );
  const ok = isAvailableStart(input.startAt, {
    workHours: config.workHours,
    durationMinutes: minutes,
    intervalMinutes: config.slotIntervalMinutes!,
    busy,
    notBefore: input.now.getTime(),
    timeZone: config.timezone,
  });
  if (!ok) throw new DomainError("SLOT_UNAVAILABLE", "The chosen start time is not available");
  return {
    startAt: input.startAt,
    endAt: new Date(input.startAt.getTime() + minutes * 60_000),
    durationMinutes: minutes,
    date,
    timezone: config.timezone,
  };
}
