/**
 * E-mail worker entry (F4.5): `npm run email:worker`, or the Compose service `email-worker`.
 * Sends the outbox via SMTP. Needs DATABASE_URL and the SMTP_* variables; publishes no port.
 * Without a complete SMTP configuration it sends nothing: jobs stay pending (no request is lost),
 * the heartbeat is not written, so the container reports unhealthy until SMTP is configured.
 */
import { createDatabase } from "../db/client.ts";
import { describeEmailConfig, emailConfig, readEnv, requireValue } from "../config/env.ts";
import { jsonLogger as log } from "../email/log.ts";
import { createSmtpTransport } from "../email/mailer.ts";
import { outboxCounts } from "../email/outbox.ts";
import { runWorker } from "../email/worker.ts";

/** Waits `ms`, or less when the worker is stopped. */
function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

const env = readEnv();
const { db, close } = createDatabase(requireValue(env.DATABASE_URL, "DATABASE_URL"), { max: 2 });
const controller = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    log.info({ signal }, "email.worker_stopping");
    controller.abort();
  });
}

const smtp = emailConfig(env);
log.info({ ...describeEmailConfig(env) }, "email.worker_config");
try {
  if (!smtp.ok) {
    // Idle without sending; tell the operator every ten minutes which variables are missing.
    while (!controller.signal.aborted) {
      log.error({ missing: smtp.missing }, "email.not_configured");
      await sleep(600_000, controller.signal);
    }
  } else {
    const transport = createSmtpTransport(smtp.config);
    try {
      log.info({ ...(await outboxCounts(db)) }, "email.worker_started");
      await runWorker(db, transport, smtp.config, log, controller.signal);
    } finally {
      transport.close();
    }
  }
} finally {
  await close();
}
