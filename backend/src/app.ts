/**
 * Fastify application factory. Builds a fully configured app without listening, so tests use
 * `app.inject()` and the server entry (server.ts) only adds `listen` and shutdown handling.
 */
import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { TokenVerifier } from "./auth/clerk-verifier.ts";
import type { IdentityProvider } from "./auth/identity.ts";
import { defaultAbuseConfig, type AbuseConfig, type ServerConfig } from "./config/env.ts";
import type { createDatabase } from "./db/client.ts";
import type { MediaStorage } from "./media/storage.ts";
import { authPlugin } from "./plugins/auth.ts";
import { databasePlugin } from "./plugins/database.ts";
import { errorHandlerPlugin } from "./plugins/error-handler.ts";
import { defaultRateLimits, rateLimitPlugin, type RateLimits } from "./plugins/rate-limit.ts";
import { generateRequestId, requestContextPlugin } from "./plugins/request-context.ts";
import { securityPlugin } from "./plugins/security.ts";
import { adminRoutes } from "./routes/admin.ts";
import { healthRoutes } from "./routes/health.ts";
import { meRoutes } from "./routes/me.ts";
import { publicRoutes } from "./routes/public.ts";

export interface BuildAppOptions {
  config: Pick<ServerConfig, "logLevel" | "corsOrigins" | "trustProxy"> & {
    /** Daily limit, form timing and signing secret; defaults from F2.1 (see config/env.ts). */
    abuse?: Partial<AbuseConfig>;
  };
  /** Connection string of the application role, or an existing database handle (tests). */
  databaseUrl?: string;
  database?: ReturnType<typeof createDatabase>;
  rateLimits?: Partial<RateLimits>;
  /** Replaces the JSON logger, e.g. `false` in tests. */
  logger?: boolean;
  /**
   * Clerk (F3.1): the session token verifier and the Backend API lookup. Omitted or null:
   * authentication is off (bearer tokens get 401) and account linking answers 503.
   */
  auth?: { verifier?: TokenVerifier | null; identity?: IdentityProvider | null };
  /** F4.11: the media volume. Omitted or null: uploads answer 503, uploaded photos 404. */
  media?: MediaStorage | null;
}

/** Fields that are never written to the log (security doc §5.6). */
export const redactPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "*.email",
  "*.phone",
  "*.firstName",
  "*.lastName",
  "*.street",
  "*.notes",
  "*.connectionString",
  "*.password",
];

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : { level: options.config.logLevel, redact: { paths: redactPaths, censor: "[redacted]" } },
    genReqId: generateRequestId,
    bodyLimit: 32 * 1024,
    trustProxy: options.config.trustProxy,
    return503OnClosing: true,
    routerOptions: { ignoreTrailingSlash: true, maxParamLength: 200 },
  });

  // JSON-only API: other bodies (Fastify also parses text/plain by default) get 415.
  app.removeContentTypeParser("text/plain");

  const limits: RateLimits = { ...defaultRateLimits, ...options.rateLimits };
  const abuse: AbuseConfig = { ...defaultAbuseConfig, ...options.config.abuse };
  // Production requires REQUEST_SIGNING_SECRET (config/env.ts). Elsewhere a random secret per
  // process: form tokens and daily-limit keys then only hold until the next restart.
  const signingSecret = abuse.signingSecret ?? randomBytes(32).toString("base64url");
  if (!abuse.signingSecret)
    app.log.warn("REQUEST_SIGNING_SECRET missing: using a per-process secret");

  await app.register(errorHandlerPlugin);
  await app.register(requestContextPlugin);
  await app.register(securityPlugin, { corsOrigins: options.config.corsOrigins });
  await app.register(rateLimitPlugin, { limits });
  await app.register(databasePlugin, {
    ...(options.database ? { database: options.database } : {}),
    ...(options.databaseUrl ? { connectionString: options.databaseUrl } : {}),
  });

  // After rate limiting (a flood of bad tokens is limited first) and the database (roles).
  await app.register(authPlugin, { verifier: options.auth?.verifier ?? null });

  await app.register(healthRoutes);
  const media = options.media ?? null;
  await app.register(
    publicRoutes(limits, { ...abuse, signingSecret }, media, options.auth?.identity ?? null),
    {
      prefix: "/api/v1",
    },
  );
  // Each behind a guard on the whole prefix (routes/me.ts, routes/admin.ts).
  await app.register(meRoutes(options.auth?.identity ?? null), { prefix: "/api/v1/me" });
  await app.register(adminRoutes(options.auth?.identity ?? null, limits, media), {
    prefix: "/api/v1/admin",
  });

  return app;
}
