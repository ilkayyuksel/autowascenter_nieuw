/**
 * Rules for preferred dates and for turning a request into a definitive appointment. A preferred
 * date is never a reservation; only staff schedule, and only when every rule below holds.
 */

/** Detailing work hours per ISO weekday (1 = Monday … 7 = Sunday), separate from carwash opening hours. */
export interface WorkHoursDay {
  weekday: number;
  closed: boolean;
  startsAt: string | null;
  endsAt: string | null;
}

export interface BlockedDay {
  startsOn: string;
  endsOn: string;
  /** Only full-day blocks close a date for preferences. */
  fullDay: boolean;
}

/** ISO weekday of a calendar date "YYYY-MM-DD", independent of the server time zone. */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1)).getUTCDay();
  return day === 0 ? 7 : day;
}

export type PreferredDateProblem = "closed_day" | "blocked_day";

/**
 * Whether a preferred date falls on a closed detailing day. Weekdays without configured work hours
 * are not validated: an unconfigured schedule never invents closed days.
 */
export function preferredDateProblem(
  date: string,
  workHours: readonly WorkHoursDay[],
  blocked: readonly BlockedDay[] = [],
): PreferredDateProblem | null {
  const day = workHours.find((row) => row.weekday === isoWeekday(date));
  if (day?.closed) return "closed_day";
  if (blocked.some((b) => b.fullDay && b.startsOn <= date && date <= b.endsOn))
    return "blocked_day";
  return null;
}

export type ConfirmationProblem =
  | { code: "duration_not_configured"; services: string[] }
  | { code: "final_price_missing" }
  | { code: "customer_agreement_missing" }
  | { code: "agreement_price_mismatch" }
  | { code: "start_in_past" };

/**
 * A definitive appointment needs a resolved duration for every treatment, a concrete final price
 * agreed by the customer, and a start in the future. Overlap is enforced by the database.
 */
export function confirmationProblems(input: {
  missingDurations: readonly string[];
  finalPriceCents: number | null;
  customerAgreedAt: Date | null;
  /** The amount the customer agreed to; an agreement only counts for the current final price. */
  customerAgreedPriceCents?: number | null;
  startAt: Date;
  now: Date;
}): ConfirmationProblem[] {
  const problems: ConfirmationProblem[] = [];
  if (input.missingDurations.length > 0) {
    problems.push({ code: "duration_not_configured", services: [...input.missingDurations] });
  }
  if (input.finalPriceCents === null) problems.push({ code: "final_price_missing" });
  if (input.customerAgreedAt === null) problems.push({ code: "customer_agreement_missing" });
  else if (
    input.customerAgreedPriceCents !== undefined &&
    input.finalPriceCents !== null &&
    input.customerAgreedPriceCents !== input.finalPriceCents
  ) {
    problems.push({ code: "agreement_price_mismatch" });
  }
  if (input.startAt.getTime() <= input.now.getTime()) problems.push({ code: "start_in_past" });
  return problems;
}

export const scheduledEnd = (startAt: Date, minutes: number) =>
  new Date(startAt.getTime() + minutes * 60_000);

/** A moment as wall-clock date and time in the business time zone. */
export interface LocalMoment {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM or HH:MM:SS */
  time: string;
}

export type ScheduleWindowProblem =
  "work_hours_not_configured" | "closed_day" | "exceeds_work_day" | "outside_work_hours";

const fullTime = (time: string) => (time.length === 5 ? `${time}:00` : time);

const minutesOf = (time: string) => {
  const [h, m, s] = fullTime(time).split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0) + (s ?? 0) / 60;
};

/** Length of a configured, open work day in minutes; null when closed or not configured. */
export function workDayMinutes(day: WorkHoursDay | undefined): number | null {
  if (!day || day.closed || !day.startsAt || !day.endsAt) return null;
  return minutesOf(day.endsAt) - minutesOf(day.startsAt);
}

/**
 * Whether an appointment from `start` to `end` fits the detailing work hours of its day. A weekday
 * without configured work hours is "not configured", never "open": a definitive appointment is only
 * possible on hours the owner has set. An appointment stays within one working day: with
 * `durationMinutes` given, a treatment longer than that day's work hours is "exceeds_work_day"
 * (never split over several days automatically).
 */
export function scheduleWindowProblem(
  start: LocalMoment,
  end: LocalMoment,
  workHours: readonly WorkHoursDay[],
  durationMinutes?: number,
): ScheduleWindowProblem | null {
  const day = workHours.find((row) => row.weekday === isoWeekday(start.date));
  if (!day) return "work_hours_not_configured";
  if (day.closed) return "closed_day";
  if (!day.startsAt || !day.endsAt) return "work_hours_not_configured";
  const available = workDayMinutes(day);
  if (durationMinutes !== undefined && available !== null && durationMinutes > available)
    return "exceeds_work_day";
  if (end.date !== start.date) return "outside_work_hours";
  if (fullTime(start.time) < fullTime(day.startsAt) || fullTime(end.time) > fullTime(day.endsAt))
    return "outside_work_hours";
  return null;
}
