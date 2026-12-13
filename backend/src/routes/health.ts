import type { FastifyPluginAsync } from "fastify";

/**
 * Liveness and readiness for Docker and Caddy. Responses never reveal database names, hosts,
 * versions or error messages.
 */
export const healthRoutes: FastifyPluginAsync = async (app) => {
  const noLimit = { config: { rateLimit: false } } as const;

  app.get("/health/live", noLimit, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { status: "ok" };
  });

  app.get("/health/ready", noLimit, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      // Reachable, migrated, seeded and readable with the application role.
      await app.pool.query("SELECT 1 FROM app.business_settings WHERE id = 1");
      return { status: "ok", checks: { database: "ok" } };
    } catch (error) {
      request.log.warn({ err: { message: (error as Error).message } }, "health.not_ready");
      return reply.status(503).send({ status: "unavailable", checks: { database: "unavailable" } });
    }
  });
};
