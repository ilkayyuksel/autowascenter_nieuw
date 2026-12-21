import { sql } from "drizzle-orm";
import { check, index, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { app, timestamps } from "./common.ts";
import { bookingRequests } from "./bookings.ts";
import { enquiries } from "./content.ts";

/** Transactional e-mails (F4.5): one template per form and audience. */
export const emailTemplates = [
  "contact_internal",
  "contact_confirmation",
  "business_quote_internal",
  "business_quote_confirmation",
  "gift_card_internal",
  "gift_card_confirmation",
  "booking_internal",
  "booking_confirmation",
] as const;
export type EmailTemplate = (typeof emailTemplates)[number];

export const emailTemplate = app.enum("email_template", emailTemplates);
/**
 * pending → sending → sent; failed is final (permanent SMTP refusal or attempts exhausted).
 * A `sending` row whose lock expired (worker died mid-send) is picked up again.
 */
export const emailStatus = app.enum("email_status", ["pending", "sending", "sent", "failed"]);
/** business = the fixed SMTP_NOTIFICATION_TO; customer = the e-mail of the referenced record. */
export const emailAudience = app.enum("email_audience", ["business", "customer"]);

/**
 * Outbox: written in the same transaction as the enquiry or booking request it belongs to, sent
 * by the e-mail worker. It holds no copy of personal data or message content: the recipient and
 * the text are rendered from the referenced row at send time, so deleting that row also removes
 * its jobs (cascade). `last_error` holds a short code only, never server responses or content.
 */
export const emailOutbox = app.table(
  "email_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    template: emailTemplate("template").notNull(),
    audience: emailAudience("audience").notNull(),
    enquiryId: uuid("enquiry_id").references(() => enquiries.id, { onDelete: "cascade" }),
    bookingRequestId: uuid("booking_request_id").references(() => bookingRequests.id, {
      onDelete: "cascade",
    }),
    status: emailStatus("status").notNull().default("pending"),
    attempts: smallint("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** Stable Message-ID header, the same on every attempt, so receivers can drop duplicates. */
    messageId: text("message_id").notNull().unique(),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check(
      "email_outbox_one_source",
      sql`(${t.enquiryId} IS NOT NULL)::int + (${t.bookingRequestId} IS NOT NULL)::int = 1`,
    ),
    check("email_outbox_attempts_range", sql`${t.attempts} BETWEEN 0 AND 100`),
    check("email_outbox_last_error_length", sql`char_length(${t.lastError}) <= 64`),
    check("email_outbox_sent_at", sql`(${t.status} = 'sent') = (${t.sentAt} IS NOT NULL)`),
    // One job per template and record: a replayed submission can never queue a second e-mail.
    uniqueIndex("email_outbox_enquiry_template_key").on(t.enquiryId, t.template),
    uniqueIndex("email_outbox_booking_template_key").on(t.bookingRequestId, t.template),
    index("email_outbox_due_idx").on(t.status, t.nextAttemptAt),
  ],
);
