import fp from "fastify-plugin";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";

export interface SecurityPluginOptions {
  /** Exact origins allowed by CORS; empty = no CORS headers (same origin behind Caddy). */
  corsOrigins: string[];
}

/** Security headers for a JSON API, plus a CORS allowlist. Website headers stay in nitro.config.ts. */
export const securityPlugin = fp<SecurityPluginOptions>(
  async (app, options) => {
    await app.register(helmet, {
      // The API serves JSON only: nothing may be framed, embedded or executed.
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: "same-origin" },
      referrerPolicy: { policy: "no-referrer" },
    });
    const allowed = new Set(options.corsOrigins);
    await app.register(cors, {
      origin: (origin, callback) => {
        // No Origin header: same-origin or non-browser client; CORS does not apply.
        if (!origin) return callback(null, false);
        callback(null, allowed.has("*") || allowed.has(origin));
      },
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Idempotency-Key",
        "If-Match",
        "X-Request-Id",
      ],
      exposedHeaders: ["X-Request-Id", "Retry-After", "ETag"],
      credentials: false,
      maxAge: 600,
    });
  },
  { name: "security" },
);
