/**
 * Booking lifecycle (F2.4): the one place where status changes, the final price, customer agreement,
 * scheduling, completion and cancellation are authorised. HTTP routes never change a status
 * themselves; the Clerk-protected /me and /admin routes (F3.1, F3.2: routes/admin/bookings.ts)
 * only call these functions.
 *
 * Authorisation boundary: a Principal comes from the request context (plugins/auth.ts, F3.1): a
 * guest, or a verified Clerk user resolved against the database. Staff actions go through the
 * central permission check (auth/permissions.ts, "bookings:manage"). Tests construct principals
 * directly; there is no header, body field or environment switch that creates one. The repository
 * checks again inside the transaction that a staff member is active and that a customer owns the
 * request.
 */
import type { Database } from "../db/client.ts";
import type { BookingStatus } from "../../../packages/domain/src/index.ts";
import type { Principal } from "../plugins/request-context.ts";
import {
  getBookingRequest,
  recordCustomerAgreement,
  recordFinalPrice,
  scheduleAndConfirm,
  transitionBookingRequest,
  updateAdminNotes,
  type Actor,
} from "../repositories/booking-requests.ts";
import { DomainError } from "../repositories/errors.ts";
import { authorize } from "../auth/permissions.ts";

interface Target {
  id: string;
  /** Version the caller last saw (optimistic locking). */
  expectedVersion: number;
  /** Request id for the audit log. */
  requestId?: string;
  now?: Date;
}

function staffActor(principal: Principal): Actor {
  return { type: "staff", staffMemberId: authorize(principal, "bookings:manage").staffMemberId };
}

function staffOrCustomerActor(principal: Principal): Actor {
  switch (principal.kind) {
    case "guest":
      throw new DomainError("UNAUTHENTICATED", "Sign in first");
    case "user":
      // Signed in, but no customer profile yet (GET /me creates it): owns no request.
      throw new DomainError("FORBIDDEN", "No customer profile");
    case "staff":
      return staffActor(principal);
    case "customer":
      return { type: "customer", customerId: principal.customerId };
  }
}

const optional = <T>(value: T | undefined, key: string) =>
  value === undefined ? {} : { [key]: value };

/** Staff move a request: requested → under_review → accepted, confirmed → accepted (reschedule). */
export async function changeStatus(
  db: Database,
  principal: Principal,
  input: Target & {
    to: Exclude<BookingStatus, "confirmed" | "cancelled" | "completed">;
    note?: string;
  },
) {
  const actor = staffActor(principal);
  return transitionBookingRequest(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    to: input.to,
    actor,
    ...optional(input.note, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/** Releases the slot of a confirmed appointment so it can be planned again (confirmed → accepted). */
export const reschedule = (db: Database, principal: Principal, input: Target & { note?: string }) =>
  changeStatus(db, principal, { ...input, to: "accepted" });

/** Staff set the concrete final price (never copied from a from-price or a price on request). */
export async function setFinalPrice(
  db: Database,
  principal: Principal,
  input: Target & { finalPriceCents: number; note?: string },
) {
  const actor = staffActor(principal);
  if (actor.type !== "staff") throw new DomainError("FORBIDDEN", "Staff only");
  return recordFinalPrice(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    finalPriceCents: input.finalPriceCents,
    customerAgreedAt: null,
    staffMemberId: actor.staffMemberId,
    ...optional(input.note, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/**
 * The customer agrees to the final price they were shown (`agreedPriceCents`). A customer agrees on
 * their own request; staff record an agreement given by phone or e-mail, with a note.
 */
export async function agreeToFinalPrice(
  db: Database,
  principal: Principal,
  input: Target & { agreedPriceCents: number; note?: string },
) {
  return recordCustomerAgreement(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    agreedPriceCents: input.agreedPriceCents,
    actor: staffOrCustomerActor(principal),
    ...optional(input.note, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/** Staff plan a concrete slot and confirm (accepted → confirmed); see scheduleAndConfirm. */
export async function scheduleAppointment(
  db: Database,
  principal: Principal,
  input: Target & { startAt: Date; note?: string },
) {
  const actor = staffActor(principal);
  if (actor.type !== "staff") throw new DomainError("FORBIDDEN", "Staff only");
  return scheduleAndConfirm(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    startAt: input.startAt,
    staffMemberId: actor.staffMemberId,
    ...optional(input.note, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/**
 * Moves a confirmed appointment to a new slot in one transaction (F3.2): confirmed → accepted
 * (releases the old slot), then the full confirmation check of scheduleAndConfirm on the new slot.
 * If the new slot is refused for any reason, nothing changes and the original appointment stays.
 * The history shows both steps.
 */
export async function rescheduleAppointment(
  db: Database,
  principal: Principal,
  input: Target & { startAt: Date; note?: string },
) {
  const actor = staffActor(principal);
  if (actor.type !== "staff") throw new DomainError("FORBIDDEN", "Staff only");
  return db.transaction(async (tx) => {
    const released = await transitionBookingRequest(tx, {
      id: input.id,
      expectedVersion: input.expectedVersion,
      to: "accepted",
      actor,
      ...optional(input.note, "note"),
      ...optional(input.now, "now"),
      ...optional(input.requestId, "requestId"),
    });
    return scheduleAndConfirm(tx, {
      id: input.id,
      expectedVersion: released!.version,
      startAt: input.startAt,
      staffMemberId: actor.staffMemberId,
      ...optional(input.note, "note"),
      ...optional(input.now, "now"),
      ...optional(input.requestId, "requestId"),
    });
  });
}

/** Staff replace the internal note of a request (never shown to the customer). */
export async function setAdminNotes(
  db: Database,
  principal: Principal,
  input: Target & { adminNotes: string | null },
) {
  const actor = staffActor(principal);
  if (actor.type !== "staff") throw new DomainError("FORBIDDEN", "Staff only");
  return updateAdminNotes(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    adminNotes: input.adminNotes,
    staffMemberId: actor.staffMemberId,
    ...optional(input.requestId, "requestId"),
  });
}

/** Staff mark a confirmed appointment as done, at or after its start. */
export async function completeAppointment(
  db: Database,
  principal: Principal,
  input: Target & { note?: string },
) {
  return transitionBookingRequest(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    to: "completed",
    actor: staffActor(principal),
    ...optional(input.note, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/**
 * Cancellation. A customer cancels only their own request while it is not confirmed; a confirmed
 * appointment is cancelled by staff (decision B7), always with a reason. The cancelled request
 * keeps its history and times, and no longer occupies the calendar.
 */
export async function cancelBookingRequest(
  db: Database,
  principal: Principal,
  input: Target & { reason?: string },
) {
  return transitionBookingRequest(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    to: "cancelled",
    actor: staffOrCustomerActor(principal),
    ...optional(input.reason, "note"),
    ...optional(input.now, "now"),
    ...optional(input.requestId, "requestId"),
  });
}

/** Request with items and full status history; a customer sees only their own requests. */
export async function bookingHistory(db: Database, principal: Principal, id: string) {
  const actor = staffOrCustomerActor(principal);
  const found = await getBookingRequest(db, id);
  if (!found || (actor.type === "customer" && found.request.customerId !== actor.customerId)) {
    throw new DomainError("NOT_FOUND", "Booking request not found");
  }
  return found;
}
