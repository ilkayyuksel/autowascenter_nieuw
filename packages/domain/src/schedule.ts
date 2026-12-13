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
  | { code: "start_in_past" };

/**
 * A definitive appointment needs a resolved duration for every treatment, a concrete final price
 * agreed by the customer, and a start in the future. Overlap is enforced by the database.
 */
export function confirmationProblems(input: {
  missingDurations: readonly string[];
  finalPriceCents: number | null;
  customerAgreedAt: Date | null;
  startAt: Date;
  now: Date;
}): ConfirmationProblem[] {
  const problems: ConfirmationProblem[] = [];
  if (input.missingDurations.length > 0) {
    problems.push({ code: "duration_not_configured", services: [...input.missingDurations] });
  }
  if (input.finalPriceCents === null) problems.push({ code: "final_price_missing" });
  if (input.customerAgreedAt === null) problems.push({ code: "customer_agreement_missing" });
  if (input.startAt.getTime() <= input.now.getTime()) problems.push({ code: "start_in_past" });
  return problems;
}

export const scheduledEnd = (startAt: Date, minutes: number) =>
  new Date(startAt.getTime() + minutes * 60_000);
