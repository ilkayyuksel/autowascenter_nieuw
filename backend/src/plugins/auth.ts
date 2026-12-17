/**
 * Authentication (F3.1). One `onRequest` hook for every route:
 * - no Authorization header → the request stays a guest (the public API needs no login);
 * - `Authorization: Bearer <Clerk session token>` → verified networkless (auth/clerk-verifier.ts);
 *   any problem (malformed, expired, wrong issuer or azp, no auth configured) → 401, never a
 *   silent fallback to guest;
 * - a verified token → the principal is resolved from the database: an active staff_members row
 *   (staff/owner), else a linked customer, else a signed-in "user" without records yet.
 * The role is never read from the token. Authorisation itself happens in the services
 * (auth/permissions.ts) and in the route guards of routes/me.ts and routes/admin.ts.
 */
import { and, eq } from "drizzle-orm";
import fp from "fastify-plugin";
import { bearerToken, TokenRejectedError, type TokenVerifier } from "../auth/clerk-verifier.ts";
import type { Executor } from "../db/client.ts";
import { customers, staffMembers } from "../db/schema/index.ts";
import { ApiError } from "../http/errors.ts";
import type { Principal } from "./request-context.ts";

export interface AuthPluginOptions {
  /** null: authentication not configured; every bearer token is then refused (401). */
  verifier: TokenVerifier | null;
}

export async function resolvePrincipal(db: Executor, clerkUserId: string): Promise<Principal> {
  const [staff] = await db
    .select({ id: staffMembers.id, role: staffMembers.role })
    .from(staffMembers)
    .where(and(eq(staffMembers.clerkUserId, clerkUserId), eq(staffMembers.active, true)));
  if (staff) return { kind: "staff", staffMemberId: staff.id, role: staff.role, clerkUserId };
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.clerkUserId, clerkUserId));
  if (customer) return { kind: "customer", customerId: customer.id, clerkUserId };
  return { kind: "user", clerkUserId };
}

const unauthenticated = () =>
  new ApiError(401, "UNAUTHENTICATED", "Je sessie is ongeldig of verlopen. Meld je opnieuw aan.");

export const authPlugin = fp<AuthPluginOptions>(
  async (app, options) => {
    app.addHook("onRequest", async (request) => {
      let token: string | null;
      try {
        token = bearerToken(request.headers.authorization);
      } catch (error) {
        if (!(error instanceof TokenRejectedError)) throw error;
        request.log.warn({ reason: error.reason }, "auth.rejected");
        throw unauthenticated();
      }
      if (token === null) return;
      if (!options.verifier) {
        request.log.warn({ reason: "auth-not-configured" }, "auth.rejected");
        throw unauthenticated();
      }
      let session;
      try {
        session = await options.verifier.verify(token);
      } catch (error) {
        if (!(error instanceof TokenRejectedError)) throw error;
        // The reason is a short code; the token and its claims are never logged.
        request.log.warn({ reason: error.reason }, "auth.rejected");
        throw unauthenticated();
      }
      request.principal = await resolvePrincipal(app.db, session.clerkUserId);
    });
  },
  { name: "auth", dependencies: ["request-context", "database"] },
);
