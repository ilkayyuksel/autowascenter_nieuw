/**
 * Real availability of the one detailing team (F4.16). Pure functions: the backend loads the work
 * hours, the slot interval, the configured durations and every busy period from PostgreSQL and is
 * the only caller that decides what a customer may book. Nothing here invents a duration, a work
 * day, an interval or a travel buffer: missing configuration means "no slots". F4.17 adds the
 * owner's fixed travel buffer between consecutive appointments at different physical places.
 */
import { isoWeekday, type WorkHoursDay } from "./schedule.ts";

/** A half-open period [start, end) in epoch milliseconds. */
export interface BusyPeriod {
  start: number;
  end: number;
}

export const MIN_SLOT_INTERVAL_MINUTES = 5;
export const MAX_SLOT_INTERVAL_MINUTES = 240;

export const isValidSlotInterval = (minutes: number) =>
  Number.isInteger(minutes) &&
  minutes >= MIN_SLOT_INTERVAL_MINUTES &&
  minutes <= MAX_SLOT_INTERVAL_MINUTES &&
  minutes % 5 === 0;

const pad = (n: number) => String(n).padStart(2, "0");

/** Offset of a time zone from UTC at a moment, in minutes (Europe/Brussels: 60 or 120). */
function offsetMinutes(moment: number, timeZone: string): number {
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
      .formatToParts(new Date(moment))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts["year"]),
    Number(parts["month"]) - 1,
    Number(parts["day"]),
    Number(parts["hour"]),
    Number(parts["minute"]),
    Number(parts["second"]),
  );
  return Math.round((asUtc - Math.floor(moment / 1000) * 1000) / 60_000);
}

/**
 * The UTC moment of a wall-clock time in a time zone, or null when that local time does not exist
 * (the hour skipped when summer time starts). An ambiguous time (the hour repeated when summer
 * time ends) resolves to its first occurrence.
 */
export function zonedTimeToUtc(
  date: string,
  minutesOfDay: number,
  timeZone: string,
): number | null {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) + minutesOfDay * 60_000;
  // Two passes settle the offset; the result must read back as the same wall-clock time.
  const candidates = [
    wall - offsetMinutes(wall - 12 * 3_600_000, timeZone) * 60_000,
    wall - offsetMinutes(wall + 12 * 3_600_000, timeZone) * 60_000,
  ].sort((a, b) => a - b);
  for (const candidate of candidates) {
    if (candidate + offsetMinutes(candidate, timeZone) * 60_000 === wall) return candidate;
  }
  return null;
}

/** Wall-clock "YYYY-MM-DD" and "HH:MM" of a moment in a time zone. */
export function zonedParts(moment: number, timeZone: string): { date: string; time: string } {
  const local = new Date(moment + offsetMinutes(moment, timeZone) * 60_000);
  return {
    date: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`,
    time: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`,
  };
}

/** Calendar date plus `days`, independent of any time zone. */
export function addCalendarDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const minutesOfDay = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export type DayStatus = "available" | "full" | "closed" | "not_configured" | "too_long" | "past";

export interface Slot {
  /** Start as an ISO 8601 UTC moment. */
  startAt: string;
  /** Local start time "HH:MM" in the business time zone. */
  time: string;
}

/**
 * Every start time on one local date at which a treatment of `durationMinutes` fits entirely in
 * the detailing work hours of that weekday and overlaps no busy period. Starts lie on a grid of
 * `intervalMinutes` from the opening time; a start must lie after `notBefore`. The team is one
 * capacity for the Detailcenter and on site, so every busy period counts, wherever it takes place.
 */
export function dayAvailability(input: {
  date: string;
  workHours: readonly WorkHoursDay[];
  durationMinutes: number;
  intervalMinutes: number;
  busy: readonly BusyPeriod[];
  notBefore: number;
  timeZone: string;
  /**
   * F4.17: where the candidate takes place, the active appointments with their places (also part
   * of `busy`) and the travel buffer (null = not configured). Omitted: no travel check.
   */
  travel?: {
    location: PhysicalLocation;
    visits: readonly ScheduledVisit[];
    bufferMinutes: number | null;
  };
}): { status: DayStatus; slots: Slot[] } {
  const day = input.workHours.find((row) => row.weekday === isoWeekday(input.date));
  if (!day || (!day.closed && (!day.startsAt || !day.endsAt)))
    return { status: "not_configured", slots: [] };
  if (day.closed) return { status: "closed", slots: [] };
  const opens = minutesOfDay(day.startsAt!);
  const closes = minutesOfDay(day.endsAt!);
  if (input.durationMinutes > closes - opens) return { status: "too_long", slots: [] };
  const closeAt = zonedTimeToUtc(input.date, closes, input.timeZone);
  const slots: Slot[] = [];
  let anyFuture = false;
  for (let local = opens; local + input.durationMinutes <= closes; local += input.intervalMinutes) {
    const start = zonedTimeToUtc(input.date, local, input.timeZone);
    if (start === null || closeAt === null) continue;
    const end = start + input.durationMinutes * 60_000;
    // Measured in real time: across a clock change the wall-clock end may differ from start + n.
    if (end > closeAt) continue;
    if (start <= input.notBefore) continue;
    anyFuture = true;
    if (input.busy.some((b) => b.start < end && start < b.end)) continue;
    const travel = input.travel;
    if (
      travel &&
      travelProblem({ start, end, location: travel.location }, travel.visits, travel.bufferMinutes)
    )
      continue;
    slots.push({
      startAt: new Date(start).toISOString(),
      time: zonedParts(start, input.timeZone).time,
    });
  }
  if (slots.length > 0) return { status: "available", slots };
  return { status: anyFuture ? "full" : "past", slots };
}

/** Whether `startAt` is exactly one of the starts `dayAvailability` offers for its date. */
export function isAvailableStart(
  startAt: Date,
  input: Omit<Parameters<typeof dayAvailability>[0], "date">,
): boolean {
  return slotProblem(startAt, input) === null;
}

/**
 * Why `startAt` is not bookable, or null when `dayAvailability` offers exactly this start.
 * "travel_buffer": the start lies on the grid in free time, but the move from the previous or to
 * the next appointment at another location does not leave the travel buffer (F4.17).
 */
export function slotProblem(
  startAt: Date,
  input: Omit<Parameters<typeof dayAvailability>[0], "date">,
): "unavailable" | "travel_buffer" | null {
  const date = zonedParts(startAt.getTime(), input.timeZone).date;
  const iso = startAt.toISOString();
  const { travel, ...withoutTravel } = input;
  const free = dayAvailability({ ...withoutTravel, date }).slots.some((s) => s.startAt === iso);
  if (!free) return "unavailable";
  if (!travel) return null;
  const start = startAt.getTime();
  const end = start + input.durationMinutes * 60_000;
  return travelProblem(
    { start, end, location: travel.location },
    travel.visits,
    travel.bufferMinutes,
  )
    ? "travel_buffer"
    : null;
}

// ---- F4.17: fixed travel buffer between appointments at different physical locations ---------

export const MIN_TRAVEL_BUFFER_MINUTES = 0;
export const MAX_TRAVEL_BUFFER_MINUTES = 240;

/** 0 is an explicit choice (no buffer); null (not configured) is never valid here. */
export const isValidTravelBuffer = (minutes: number) =>
  Number.isInteger(minutes) &&
  minutes >= MIN_TRAVEL_BUFFER_MINUTES &&
  minutes <= MAX_TRAVEL_BUFFER_MINUTES &&
  minutes % 5 === 0;

/**
 * Where the team physically works for an appointment. The Detailcenter is one fixed place. On
 * site, `addressKey` is the normalised service address of the booking's own snapshot, or null when
 * that address is incomplete: an unknown place is never the same as any other place.
 */
export type PhysicalLocation =
  { kind: "detailcenter" } | { kind: "on_site"; addressKey: string | null };

/** An active appointment or reserved request: its treatment time and where it takes place. */
export interface ScheduledVisit extends BusyPeriod {
  location: PhysicalLocation;
}

const normalisePart = (value: string) =>
  value
    .normalize("NFKC")
    .toLocaleLowerCase("nl-BE")
    // Separators people type differently ("Kerkstraat 1, bus 2" / "kerkstraat 1 bus 2").
    .replace(/[.,;]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * A comparable key of a structured service address (street with house number, postcode, city),
 * ignoring case, accents written as compatibility characters, punctuation between parts and extra
 * spaces. Null when the address is incomplete (no house number, no 4-digit postcode, no city):
 * then it cannot be compared reliably and counts as a different place. No geocoding, no guessing.
 */
export function serviceAddressKey(address: {
  street: string | null | undefined;
  postcode: string | null | undefined;
  city: string | null | undefined;
}): string | null {
  const street = normalisePart(address.street ?? "");
  const postcode = (address.postcode ?? "").trim();
  const city = normalisePart(address.city ?? "");
  if (!/\p{L}/u.test(street) || !/\d/.test(street)) return null;
  if (!/^\d{4}$/.test(postcode) || !city) return null;
  return `${street}|${postcode}|${city}`;
}

/** The same physical place: both in the Detailcenter, or both on site at the same known address. */
export function sameLocation(a: PhysicalLocation, b: PhysicalLocation): boolean {
  if (a.kind === "detailcenter" || b.kind === "detailcenter") return a.kind === b.kind;
  return a.addressKey !== null && a.addressKey === b.addressKey;
}

/**
 * Minutes the team needs between an appointment and the next one: 0 at the same place, the buffer
 * between different places, and null when the places differ but no buffer is configured (then
 * the move cannot be shown to be feasible).
 */
export function requiredGapMinutes(
  earlier: PhysicalLocation,
  later: PhysicalLocation,
  bufferMinutes: number | null,
): number | null {
  if (sameLocation(earlier, later)) return 0;
  return bufferMinutes;
}

/**
 * The appointments directly before and after a candidate, in time order. Only these two are its
 * neighbours: an appointment further away is separated from it by one of them, whose own move was
 * checked when it was planned. `visits` must not overlap the candidate (checked separately).
 */
export function neighbours(candidate: BusyPeriod, visits: readonly ScheduledVisit[]) {
  let previous: ScheduledVisit | null = null;
  let next: ScheduledVisit | null = null;
  for (const v of visits) {
    if (v.end <= candidate.start && (!previous || v.end > previous.end)) previous = v;
    if (v.start >= candidate.end && (!next || v.start < next.start)) next = v;
  }
  return { previous, next };
}

export interface TravelShortfall {
  side: "before" | "after";
  /** Minutes between the two treatments. */
  gapMinutes: number;
  /** Minutes required; null when no travel buffer is configured. */
  requiredMinutes: number | null;
}

/**
 * Whether placing `candidate` between its neighbours leaves the travel buffer on both sides:
 * `next.start >= previous.end + buffer` wherever the places differ. A start exactly at the end of
 * the buffer is fine. Without a configured buffer a move is only accepted when the gap is at
 * least the largest buffer that can be configured (240 minutes), so it holds for any later choice.
 * Blocked periods are no place and never need travel time; they only matter for overlap. Returns
 * the first shortfall, or null.
 */
export function travelProblem(
  candidate: ScheduledVisit,
  visits: readonly ScheduledVisit[],
  bufferMinutes: number | null,
): TravelShortfall | null {
  const { previous, next } = neighbours(candidate, visits);
  const check = (
    side: TravelShortfall["side"],
    earlier: ScheduledVisit,
    later: ScheduledVisit,
  ): TravelShortfall | null => {
    const required = requiredGapMinutes(earlier.location, later.location, bufferMinutes);
    const gapMinutes = (later.start - earlier.end) / 60_000;
    if (required !== null && gapMinutes >= required) return null;
    // Without a configured buffer, a gap of at least the largest buffer the owner can choose
    // is feasible whatever value is set later (no value is assumed; overnight gaps never block).
    if (required === null && gapMinutes >= MAX_TRAVEL_BUFFER_MINUTES) return null;
    return { side, gapMinutes, requiredMinutes: required };
  };
  return (
    (previous && check("before", previous, candidate)) ||
    (next && check("after", candidate, next)) ||
    null
  );
}

/**
 * Every pair of consecutive appointments (in time order) at different places whose gap is shorter
 * than `bufferMinutes`. Used when the owner changes the buffer and by the agenda. Pairs whose later
 * appointment started before `from` are history and are skipped.
 */
export function travelBufferConflicts<T extends ScheduledVisit>(
  visits: readonly T[],
  bufferMinutes: number,
  from = Number.NEGATIVE_INFINITY,
): { earlier: T; later: T; gapMinutes: number; missingMinutes: number }[] {
  const sorted = [...visits].sort((a, b) => a.start - b.start || a.end - b.end);
  const conflicts: { earlier: T; later: T; gapMinutes: number; missingMinutes: number }[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const earlier = sorted[i - 1]!;
    const later = sorted[i]!;
    if (later.start < from) continue;
    const required = requiredGapMinutes(earlier.location, later.location, bufferMinutes) ?? 0;
    const gapMinutes = (later.start - earlier.end) / 60_000;
    if (gapMinutes < required)
      conflicts.push({ earlier, later, gapMinutes, missingMinutes: required - gapMinutes });
  }
  return conflicts;
}
