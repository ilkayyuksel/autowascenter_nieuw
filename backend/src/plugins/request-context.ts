import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import fp from "fastify-plugin";

export type StaffRole = "owner" | "staff";

/**
 * Who is calling. Every request starts as a guest; only plugins/auth.ts replaces that, after it
 * verified a Clerk session token (F3.1). The kind then comes from the database, never from the
 * token, a header or a body:
 * - `staff`: an active `staff_members` row for the Clerk user; `role` "owner" is the owner.
 * - `customer`: a `customers` row linked to the Clerk user.
 * - `user`: a verified Clerk user without either (yet); GET /me links or creates the customer.
 */
export type Principal =
  | { kind: "guest" }
  | { kind: "user"; clerkUserId: string }
  | { kind: "customer"; customerId: string; clerkUserId: string }
  | { kind: "staff"; staffMemberId: string; role: StaffRole; clerkUserId?: string };

const safeRequestId = /^[A-Za-z0-9._-]{8,64}$/;

/** Request id: a well-formed incoming X-Request-Id (from Caddy) or a new UUID. */
export function generateRequestId(request: IncomingMessage): string {
  const incoming = request.headers["x-request-id"];
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value && safeRequestId.test(value) ? value : randomUUID();
}

export const requestContextPlugin = fp(
  async (app) => {
    // Reference types are decorated with null and set per request (Fastify guidance).
    app.decorateRequest("principal", null as never);
    app.addHook("onRequest", async (request, reply) => {
      request.principal = { kind: "guest" };
      reply.header("x-request-id", request.id);
    });
  },
  { name: "request-context" },
);
