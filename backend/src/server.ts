/**
 * Server entry: `npm start` (or `node src/server.ts` in the container). Never migrates: run
 * `npm run db:migrate` as a separate, explicit step.
 */
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { createClerkVerifier } from "./auth/clerk-verifier.ts";
import { createClerkIdentityProvider } from "./auth/identity.ts";
import { describeEnv, readEnv, requireValue, serverConfig } from "./config/env.ts";
import { LocalMediaStorage } from "./media/storage.ts";

/** Closes the app on SIGTERM/SIGINT; forces an exit if shutdown hangs. */
export function registerShutdown(
  app: FastifyInstance,
  target: Pick<NodeJS.Process, "once"> = process,
  exit: (code: number) => void = (code) => process.exit(code),
  timeoutMs = 10_000,
) {
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, "server.shutdown");
    const timer = setTimeout(() => {
      app.log.error("server.shutdown_timeout");
      exit(1);
    }, timeoutMs);
    timer.unref();
    app.close().then(
      () => {
        clearTimeout(timer);
        exit(0);
      },
      (error: unknown) => {
        app.log.error({ err: error }, "server.shutdown_failed");
        exit(1);
      },
    );
  };
  target.once("SIGTERM", () => shutdown("SIGTERM"));
  target.once("SIGINT", () => shutdown("SIGINT"));
  return shutdown;
}

export async function startServer() {
  const env = readEnv();
  const config = serverConfig(env);
  // F4.11: the media volume must exist and be writable, or the API does not start with it.
  let media: LocalMediaStorage | null = null;
  if (env.MEDIA_ROOT) {
    media = new LocalMediaStorage(env.MEDIA_ROOT);
    await media.init();
  }
  const app = await buildApp({
    media,
    config,
    databaseUrl: requireValue(env.DATABASE_URL, "DATABASE_URL"),
    auth: {
      verifier: config.auth.verifier ? createClerkVerifier(config.auth.verifier) : null,
      identity: config.auth.secretKey ? createClerkIdentityProvider(config.auth.secretKey) : null,
    },
  });
  app.log.info(describeEnv(env), "server.config");
  if (!config.auth.verifier) app.log.warn("Clerk not configured: every bearer token gets 401");
  if (!media) app.log.warn("MEDIA_ROOT not set: photo uploads are off");
  registerShutdown(app);
  await app.listen({ host: config.host, port: config.port });
  return app;
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  startServer().catch((error: unknown) => {
    // The configuration error lists variable names only, never values.
    console.error("Server failed to start:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
