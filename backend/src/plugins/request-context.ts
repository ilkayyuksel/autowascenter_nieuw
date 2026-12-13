import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import fp from "fastify-plugin";

/**
 * Who is calling. In F2.3 every request is a guest: there is no login yet, and a customer or
 * staff identity is never taken from a header or body. F3 replaces `resolvePrincipal` with
 * Clerk token verification (customer → customers.clerk_user_id, staff → staff_members).
 */
export type Principal =
  | { kind: "guest" }
  | { kind: "customer"; customerId: string; clerkUserId: string }
  | { kind: "staff"; staffMemberId: string; role: "owner" | "staff" };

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
