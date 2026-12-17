/**
 * /api/v1/admin (F3.1): only the guard and the session endpoint. The admin CRUD API follows in
 * F3.2 inside this plugin, so every admin route sits behind the same guard: guests get 401, a
 * signed-in user without an active staff_members row gets 403. Rights per action come from
 * auth/permissions.ts; the role is read from the database by plugins/auth.ts.
 */
import type { FastifyPluginAsync } from "fastify";
import { ApiError } from "../http/errors.ts";
import { rolePermissions } from "../auth/permissions.ts";

export const adminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("vary", "authorization");
    if (request.principal.kind === "guest") {
      throw new ApiError(401, "UNAUTHENTICATED", "Meld je eerst aan.");
    }
    if (request.principal.kind !== "staff") {
      throw new ApiError(403, "FORBIDDEN", "Je hebt geen toegang tot deze actie.");
    }
  });

  /** Who is signed in as staff and what that role may do (for the admin UI in F4). */
  app.get("/session", async (request) => {
    const principal = request.principal as Extract<typeof request.principal, { kind: "staff" }>;
    return {
      data: {
        role: principal.role,
        permissions: [...rolePermissions[principal.role]].sort(),
      },
    };
  });
};
