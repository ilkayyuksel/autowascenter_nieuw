export const bookingStatuses = [
  "requested",
  "under_review",
  "accepted",
  "confirmed",
  "completed",
  "cancelled",
] as const;
export type BookingStatus = (typeof bookingStatuses)[number];

export const actorTypes = ["customer", "guest", "staff", "system"] as const;
export type ActorType = (typeof actorTypes)[number];

/** Statuses that occupy the calendar; confirmed appointments may never overlap. */
export const scheduledStatuses = [
  "confirmed",
  "completed",
] as const satisfies readonly BookingStatus[];

const staffTransitions: Record<BookingStatus, readonly BookingStatus[]> = {
  requested: ["under_review", "accepted", "cancelled"],
  under_review: ["accepted", "cancelled"],
  accepted: ["confirmed", "cancelled"],
  confirmed: ["accepted", "completed", "cancelled"],
  completed: [],
  cancelled: [],
};

/** Customers cancel only their own unconfirmed requests; a confirmed appointment goes through staff. */
const customerCancellableFrom: readonly BookingStatus[] = ["requested", "under_review", "accepted"];

export function canTransition(from: BookingStatus, to: BookingStatus, actor: ActorType): boolean {
  if (actor === "staff") return staffTransitions[from].includes(to);
  if (actor === "customer") return to === "cancelled" && customerCancellableFrom.includes(from);
  return false;
}

/** Source statuses from which `actor` may move a request to `to` (for conditional updates). */
export function allowedFromStatuses(to: BookingStatus, actor: ActorType): BookingStatus[] {
  return bookingStatuses.filter((from) => canTransition(from, to, actor));
}

export const isFinalStatus = (status: BookingStatus) =>
  status === "completed" || status === "cancelled";
