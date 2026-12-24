/**
 * Real availability of the one detailing team (F4.16). Pure functions: the backend loads the work
 * hours, the slot interval, the configured durations and every busy period from PostgreSQL and is
 * the only caller that decides what a customer may book. Nothing here invents a duration, a work
 * day, an interval or a travel buffer: missing configuration means "no slots".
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
  const date = zonedParts(startAt.getTime(), input.timeZone).date;
  const iso = startAt.toISOString();
  return dayAvailability({ ...input, date }).slots.some((slot) => slot.startAt === iso);
}
