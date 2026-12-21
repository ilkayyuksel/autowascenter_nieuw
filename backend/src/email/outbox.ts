/**
 * E-mail outbox (F4.5). Jobs are written in the transaction that stores the enquiry or booking
 * request, so a stored request always has its e-mails queued and a rolled-back request has none.
 * The worker claims due jobs with FOR UPDATE SKIP LOCKED (several workers never take the same
 * job), sends outside the transaction and then marks the result.
 *
 * Delivery is at-least-once: if a worker dies after the SMTP server accepted a message but before
 * the job was marked sent, the job is sent again after its lock expires, with the same Message-ID.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { business } from "../../../src/lib/site.ts";
import type { Executor } from "../db/client.ts";
import { emailOutbox, type EmailTemplate } from "../db/schema/index.ts";
import type { SendFailure } from "./mailer.ts";

export type EnquiryKind = "contact" | "business_quote" | "gift_card";

/** The domain of Message-IDs: the business mailbox's domain, never a customer's. */
const messageDomain = business.email.split("@")[1] ?? "autowascenter.be";
export const newMessageId = () => `<${randomUUID()}@${messageDomain}>`;

/** How long a claimed job stays locked; longer than the SMTP timeouts of one attempt. */
export const LOCK_SECONDS = 120;

/** Back-off after attempt n (1-based): 1, 2, 4, 8 … minutes, at most 6 hours. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(60 * 2 ** Math.max(0, attempts - 1), 6 * 3600);
}

/** Queues the internal notification and the customer confirmation of an enquiry. */
export async function enqueueEnquiryEmails(tx: Executor, enquiryId: string, kind: EnquiryKind) {
  await tx
    .insert(emailOutbox)
    .values([
      {
        template: `${kind}_internal` as EmailTemplate,
        audience: "business" as const,
        enquiryId,
        messageId: newMessageId(),
      },
      {
        template: `${kind}_confirmation` as EmailTemplate,
        audience: "customer" as const,
        enquiryId,
        messageId: newMessageId(),
      },
    ])
    .onConflictDoNothing();
}

/** Queues the internal notification and the customer confirmation of a booking request. */
export async function enqueueBookingEmails(tx: Executor, bookingRequestId: string) {
  await tx
    .insert(emailOutbox)
    .values([
      {
        template: "booking_internal" as const,
        audience: "business" as const,
        bookingRequestId,
        messageId: newMessageId(),
      },
      {
        template: "booking_confirmation" as const,
        audience: "customer" as const,
        bookingRequestId,
        messageId: newMessageId(),
      },
    ])
    .onConflictDoNothing();
}

export interface ClaimedJob {
  id: string;
  template: EmailTemplate;
  audience: "business" | "customer";
  enquiryId: string | null;
  bookingRequestId: string | null;
  attempts: number;
  messageId: string;
}

/**
 * Takes up to `limit` due jobs: pending ones whose time has come, and `sending` ones whose lock
 * expired (a worker that died mid-send). Each claim counts as an attempt.
 */
export async function claimDueJobs(
  db: Executor,
  options: { limit: number; now?: Date; lockSeconds?: number },
): Promise<ClaimedJob[]> {
  const now = options.now ?? new Date();
  const lockedUntil = new Date(now.getTime() + (options.lockSeconds ?? LOCK_SECONDS) * 1000);
  const result = await db.execute<{
    id: string;
    template: EmailTemplate;
    audience: "business" | "customer";
    enquiry_id: string | null;
    booking_request_id: string | null;
    attempts: number;
    message_id: string;
  }>(sql`
    UPDATE app.email_outbox AS o
       SET status = 'sending', attempts = o.attempts + 1, locked_until = ${lockedUntil.toISOString()}
     WHERE o.id IN (
       SELECT id FROM app.email_outbox
        WHERE (status = 'pending' AND next_attempt_at <= ${now.toISOString()})
           OR (status = 'sending' AND locked_until < ${now.toISOString()})
        ORDER BY next_attempt_at, created_at
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED)
    RETURNING o.id, o.template, o.audience, o.enquiry_id, o.booking_request_id, o.attempts,
              o.message_id`);
  return result.rows.map((r) => ({
    id: r.id,
    template: r.template,
    audience: r.audience,
    enquiryId: r.enquiry_id,
    bookingRequestId: r.booking_request_id,
    attempts: Number(r.attempts),
    messageId: r.message_id,
  }));
}

export async function markSent(db: Executor, id: string, now = new Date()) {
  await db
    .update(emailOutbox)
    .set({ status: "sent", sentAt: now, lockedUntil: null, lastError: null })
    .where(and(eq(emailOutbox.id, id), eq(emailOutbox.status, "sending")));
}

/**
 * After a failed attempt: retry later with back-off, or mark the job failed when the failure is
 * permanent or the attempts are used up. Only the short error code is stored.
 */
export async function markFailure(
  db: Executor,
  job: Pick<ClaimedJob, "id" | "attempts">,
  failure: SendFailure,
  options: { maxAttempts: number; now?: Date },
): Promise<"retry" | "failed"> {
  const now = options.now ?? new Date();
  const final = failure.permanent || job.attempts >= options.maxAttempts;
  await db
    .update(emailOutbox)
    .set(
      final
        ? { status: "failed", lockedUntil: null, lastError: failure.code.slice(0, 64) }
        : {
            status: "pending",
            lockedUntil: null,
            lastError: failure.code.slice(0, 64),
            nextAttemptAt: new Date(now.getTime() + retryDelaySeconds(job.attempts) * 1000),
          },
    )
    .where(and(eq(emailOutbox.id, job.id), eq(emailOutbox.status, "sending")));
  return final ? "failed" : "retry";
}

/** Counts per status, for the worker's log line and health. */
export async function outboxCounts(db: Executor) {
  const rows = await db
    .select({ status: emailOutbox.status, count: sql<number>`count(*)::int` })
    .from(emailOutbox)
    .groupBy(emailOutbox.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.count])) as Partial<
    Record<"pending" | "sending" | "sent" | "failed", number>
  >;
}
