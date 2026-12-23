/**
 * /api/v1/me (F3.1): the signed-in customer's own profile and booking requests. A guard on the
 * whole prefix refuses guests (401); identity always comes from the verified Clerk session
 * (plugins/auth.ts), never from the body or the URL. Responses are never cached.
 */
import type { FastifyPluginAsync } from "fastify";
import type { IdentityProvider } from "../auth/identity.ts";
import { parseInput } from "../http/validation.ts";
import { ApiError } from "../http/errors.ts";
import { ownCancelInput, profilePatchInput, referenceParams } from "../schemas/me.ts";
import {
  cancelOwnBookingRequest,
  getOwnBookingRequest,
  listOwnBookingRequests,
  publicProfile,
  resolveCustomerAccount,
  updateOwnProfile,
} from "../services/customer-account.service.ts";

const iso = (value: Date | null) => (value ? value.toISOString() : null);

function ownRequest<
  T extends {
    id: string;
    createdAt: Date;
    customerAgreedAt: Date | null;
    cancelledAt: Date | null;
    scheduledStartAt: Date | null;
    scheduledEndAt: Date | null;
    history?: { createdAt: Date }[];
  },
>(row: T) {
  const { id: _id, ...rest } = row;
  return {
    ...rest,
    createdAt: row.createdAt.toISOString(),
    customerAgreedAt: iso(row.customerAgreedAt),
    cancelledAt: iso(row.cancelledAt),
    ...(row.history
      ? { history: row.history.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })) }
      : {}),
    scheduledStartAt: iso(row.scheduledStartAt),
    scheduledEndAt: iso(row.scheduledEndAt),
  };
}

export function meRoutes(identity: IdentityProvider | null): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onRequest", async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.header("vary", "authorization");
      if (request.principal.kind === "guest") {
        throw new ApiError(401, "UNAUTHENTICATED", "Meld je eerst aan.");
      }
    });

    const staffRole = (principal: { kind: string; role?: "owner" | "staff" }) =>
      principal.kind === "staff" ? (principal.role ?? null) : null;

    app.get("/", async (request) => {
      const result = await resolveCustomerAccount(app.db, identity, request.principal, {
        requestId: request.id,
      });
      if (result.outcome !== "existing") {
        request.log.info(
          { outcome: result.outcome, claimedRequests: result.claimedRequests },
          "customer.account_linked",
        );
      }
      return {
        data: {
          ...publicProfile(result.customer, staffRole(request.principal)),
          account: { outcome: result.outcome, claimedRequests: result.claimedRequests },
        },
      };
    });

    app.patch("/", async (request) => {
      const input = parseInput(profilePatchInput, request.body);
      const customer = await updateOwnProfile(app.db, identity, request.principal, {
        expectedVersion: input.expectedVersion,
        ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
        ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        requestId: request.id,
      });
      return { data: publicProfile(customer, staffRole(request.principal)) };
    });

    app.get("/booking-requests", async (request) => {
      const rows = await listOwnBookingRequests(app.db, identity, request.principal);
      return { data: rows.map(ownRequest) };
    });

    app.get("/booking-requests/:reference", async (request) => {
      const { reference } = parseInput(referenceParams, request.params);
      const found = await getOwnBookingRequest(app.db, identity, request.principal, reference);
      return { data: ownRequest(found) };
    });

    /**
     * F4.9: cancel one's own request (requested, under review or accepted). A confirmed
     * appointment answers 409 CONFIRMED_NOT_CANCELLABLE; someone else's reference 404.
     */
    app.post("/booking-requests/:reference/cancel", async (request) => {
      const { reference } = parseInput(referenceParams, request.params);
      const input = parseInput(ownCancelInput, request.body);
      const updated = await cancelOwnBookingRequest(app.db, identity, request.principal, {
        reference,
        expectedVersion: input.expectedVersion,
        ...(input.reason ? { reason: input.reason } : {}),
        requestId: request.id,
      });
      request.log.info({ status: updated.status }, "booking_request.cancelled_by_customer");
      return { data: ownRequest(updated) };
    });
  };
}
