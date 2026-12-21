/**
 * The e-mail worker (F4.5): polls the outbox, sends due jobs one by one and records the result.
 * Log lines carry the job id, template, attempt and a short error code; never addresses, names,
 * subjects, message content, SMTP responses or credentials.
 */
import { writeFile } from "node:fs/promises";
import type { EmailConfig } from "../config/env.ts";
import type { Executor } from "../db/client.ts";
import { classifySendError, type MailTransport } from "./mailer.ts";
import { claimDueJobs, markFailure, markSent } from "./outbox.ts";
import { buildJobMessage, SourceMissingError } from "./render.ts";

export interface WorkerLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export interface BatchResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

export async function processBatch(
  db: Executor,
  transport: MailTransport,
  config: Pick<EmailConfig, "notificationTo" | "maxAttempts">,
  options: { limit?: number; now?: Date; log?: WorkerLogger } = {},
): Promise<BatchResult> {
  const now = options.now ?? new Date();
  const jobs = await claimDueJobs(db, { limit: options.limit ?? 20, now });
  const result: BatchResult = { claimed: jobs.length, sent: 0, retried: 0, failed: 0 };
  for (const job of jobs) {
    const fields = { jobId: job.id, template: job.template, attempt: job.attempts };
    try {
      const message = await buildJobMessage(db, job, config);
      await transport.send(message);
      await markSent(db, job.id);
      result.sent++;
      options.log?.info(fields, "email.sent");
    } catch (error) {
      const failure =
        error instanceof SourceMissingError
          ? { permanent: true, code: "SOURCE_MISSING" }
          : classifySendError(error);
      const outcome = await markFailure(db, job, failure, { maxAttempts: config.maxAttempts, now });
      if (outcome === "failed") result.failed++;
      else result.retried++;
      const log = outcome === "failed" ? options.log?.error : options.log?.warn;
      log?.call(options.log, { ...fields, code: failure.code, outcome }, "email.failed_attempt");
    }
  }
  return result;
}

/** Path of the liveness file the container healthcheck reads (tmpfs). */
export const HEARTBEAT_FILE = "/tmp/email-worker.heartbeat";

export async function writeHeartbeat(path = HEARTBEAT_FILE) {
  try {
    await writeFile(path, String(Date.now()));
  } catch {
    /* no writable /tmp (e.g. tests): the healthcheck then reports unhealthy, nothing else */
  }
}

/** Runs until `signal` aborts. A failing poll (database down) is logged and retried. */
export async function runWorker(
  db: Executor,
  transport: MailTransport,
  config: Pick<EmailConfig, "notificationTo" | "maxAttempts" | "pollSeconds">,
  log: WorkerLogger,
  signal: AbortSignal,
) {
  while (!signal.aborted) {
    try {
      // Drain: keep going while a full batch came back.
      let batch: BatchResult;
      do {
        batch = await processBatch(db, transport, config, { log });
      } while (batch.claimed === 20 && !signal.aborted);
      await writeHeartbeat();
    } catch (error) {
      log.error({ code: (error as { code?: unknown })?.code ?? "UNKNOWN" }, "email.poll_failed");
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, config.pollSeconds * 1000);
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
}
