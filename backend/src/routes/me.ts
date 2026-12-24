/**
 * /api/v1/me (F3.1): the signed-in customer's own profile and booking requests. A guard on the
 * whole prefix refuses guests (401); identity always comes from the verified Clerk session
 * (plugins/auth.ts), never from the body or the URL. Responses are never cached.
 */
import type { FastifyPluginAsync } from "fastify";
import type { IdentityProvider } from "../auth/identity.ts";
import { parseInput } from "../http/validation.ts";
import { ApiError } from "../http/errors.ts";
import {
  appointmentsQuery,
  onboardingInput,
  ownCancelInput,
  profilePatchInput,
  referenceParams,
} from "../schemas/me.ts";
import {
  cancelOwnBookingRequest,
  completeOwnOnboarding,
  getOwnBookingRequest,
  getOwnProfile,
  listOwnAppointments,
  listOwnBookingRequests,
  publicProfile,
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
      const { link, emailSync, profile } = await getOwnProfile(
        app.db,
        identity,
        request.principal,
        { requestId: request.id },
      );
      if (link.outcome !== "existing") {
        request.log.info(
          { outcome: link.outcome, claimedRequests: link.claimedRequests },
          "customer.account_linked",
        );
      }
      if (emailSync === "synced") request.log.info("customer.email_synced");
      return {
        data: {
          ...publicProfile(profile, staffRole(request.principal)),
          emailSync,
          account: { outcome: link.outcome, claimedRequests: link.claimedRequests },
        },
      };
    });

    /**
     * F4.14: whether the signed-in user is active staff, without side effects (no customer record
     * is linked or created, unlike GET /me). The website asks this before the admin session, so a
     * customer's page view does not end in an expected 403. It grants nothing: every admin route
     * still checks staff_members itself, and GET /admin/session still answers 403 to non-staff.
     */
    app.get("/access", async (request) => ({
      data: { staffRole: staffRole(request.principal) },
    }));

    /**
     * F4.10: completes the registration once (names, gsm, account type, company, addresses).
     * Only ever a customer: nothing here reads or writes staff_members or roles.
     */
    app.post("/onboarding", async (request) => {
      const input = parseInput(onboardingInput, request.body);
      const profile = await completeOwnOnboarding(app.db, identity, request.principal, {
        ...input,
        requestId: request.id,
      });
      request.log.info({ accountType: profile.customer.accountType }, "customer.onboarded");
      return { data: publicProfile(profile, staffRole(request.principal)) };
    });

    app.patch("/", async (request) => {
      const input = parseInput(profilePatchInput, request.body);
      const profile = await updateOwnProfile(app.db, identity, request.principal, {
        ...input,
        requestId: request.id,
      });
      return { data: publicProfile(profile, staffRole(request.principal)) };
    });

    app.get("/booking-requests", async (request) => {
      const rows = await listOwnBookingRequests(app.db, identity, request.principal);
      return { data: rows.map(ownRequest) };
    });

    /**
     * Account popup: the full history in pages, upcoming (soonest first) or past (most recent
     * first). Only the signed-in customer's own requests; the query never names a customer.
     */
    app.get("/appointments", async (request) => {
      const query = parseInput(appointmentsQuery, request.query);
      const { rows, page } = await listOwnAppointments(app.db, identity, request.principal, query);
      return { data: rows.map(ownRequest), page };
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
