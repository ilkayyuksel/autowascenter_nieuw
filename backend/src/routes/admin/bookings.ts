/**
 * /api/v1/admin/booking-requests (F3.2). Every action calls services/booking-lifecycle.service.ts:
 * no route writes a status, a price or a slot itself. Each action needs the `expectedVersion` the
 * caller last saw; a stale one gets 409 VERSION_CONFLICT and nothing changes. The response is the
 * fresh detail, so the admin UI always shows what the database holds.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { parseInput } from "../../http/validation.ts";
import {
  agreementAction,
  bookingListQuery,
  cancelAction,
  finalPriceAction,
  idParams,
  notesPatch,
  scheduleAction,
  versionedAction,
} from "../../schemas/admin.ts";
import {
  agreeToFinalPrice,
  cancelBookingRequest,
  changeStatus,
  completeAppointment,
  reschedule,
  rescheduleAppointment,
  scheduleAppointment,
  setAdminNotes,
  setFinalPrice,
} from "../../services/booking-lifecycle.service.ts";
import {
  getBookingRequestForStaff,
  listBookingRequests,
} from "../../services/admin-bookings.service.ts";
import { DomainError } from "../../repositories/errors.ts";

const optional = <T>(value: T | undefined, key: string) =>
  value === undefined ? {} : { [key]: value };

export const bookingRoutes: FastifyPluginAsync = async (app) => {
  const detail = async (request: FastifyRequest, id: string) => ({
    data: await getBookingRequestForStaff(app.db, request.principal, id),
  });

  app.get("/booking-requests", async (request) => {
    const query = parseInput(bookingListQuery, request.query);
    return listBookingRequests(app.db, request.principal, query);
  });

  app.get("/booking-requests/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    return detail(request, id);
  });

  /** Internal note only; everything else changes through the actions below. */
  app.patch("/booking-requests/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(notesPatch, request.body);
    await setAdminNotes(app.db, request.principal, { id, ...body, requestId: request.id });
    return detail(request, id);
  });

  /** requested → under_review */
  app.post("/booking-requests/:id/review", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(versionedAction, request.body);
    await changeStatus(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      to: "under_review",
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /**
   * requested | under_review → accepted. Releasing a confirmed slot is a separate, explicit action
   * (/release or /reschedule), so "accept" can never free a planned appointment by accident.
   */
  app.post("/booking-requests/:id/accept", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(versionedAction, request.body);
    const current = await getBookingRequestForStaff(app.db, request.principal, id);
    // The version pins the status: if it matches, the row is in this status inside the transaction.
    if (current.version === body.expectedVersion && current.status === "confirmed") {
      throw new DomainError("INVALID_TRANSITION", "Use release or reschedule", {
        from: "confirmed",
        to: "accepted",
      });
    }
    await changeStatus(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      to: "accepted",
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** Final price (set or change, while not confirmed). Agreement is a separate step. */
  app.post("/booking-requests/:id/final-price", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(finalPriceAction, request.body);
    await setFinalPrice(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      finalPriceCents: body.finalPriceCents,
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** Staff record the customer's agreement to exactly the current final price, with how. */
  app.post("/booking-requests/:id/customer-agreement", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(agreementAction, request.body);
    await agreeToFinalPrice(app.db, request.principal, { id, ...body, requestId: request.id });
    return detail(request, id);
  });

  /** accepted → confirmed at `startAt`; end = start + configured durations (server). */
  app.post("/booking-requests/:id/schedule", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(scheduleAction, request.body);
    await scheduleAppointment(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      startAt: new Date(body.startAt),
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** A confirmed appointment to a new slot, atomically; refused → the old slot stays. */
  app.post("/booking-requests/:id/reschedule", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(scheduleAction, request.body);
    await rescheduleAppointment(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      startAt: new Date(body.startAt),
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** confirmed → accepted: frees the slot without a new one (plan later). */
  app.post("/booking-requests/:id/release", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(versionedAction, request.body);
    await reschedule(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** confirmed → completed, at or after the start. */
  app.post("/booking-requests/:id/complete", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(versionedAction, request.body);
    await completeAppointment(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      ...optional(body.note, "note"),
      requestId: request.id,
    });
    return detail(request, id);
  });

  /** Any open or confirmed request → cancelled, always with a reason. */
  app.post("/booking-requests/:id/cancel", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(cancelAction, request.body);
    await cancelBookingRequest(app.db, request.principal, {
      id,
      expectedVersion: body.expectedVersion,
      reason: body.reason,
      requestId: request.id,
    });
    return detail(request, id);
  });
};
