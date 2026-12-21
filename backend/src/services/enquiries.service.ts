/**
 * Contact, business quote and gift card enquiries. Validated with the website's own schemas
 * (src/lib/commercial.ts), stored in `enquiries` with a reference AV-<year>-<number>, and made
 * idempotent through `idempotency_keys`. The internal notification and the customer confirmation
 * are queued in the same transaction (email_outbox, F4.5) and sent by the e-mail worker.
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { contactSchema, giftSchema, quoteSchema } from "../../../src/lib/commercial.ts";
import type { Database, Executor } from "../db/client.ts";
import { businessSettings, enquiries, idempotencyKeys } from "../db/schema/index.ts";
import { ApiError, issueFields } from "../http/errors.ts";
import { localDate } from "../repositories/booking-requests.ts";
import { giftCardInput } from "../schemas/public.ts";
import { enqueueEnquiryEmails } from "../email/outbox.ts";
import type { Principal } from "../plugins/request-context.ts";

export type EnquiryKind = "contact" | "business_quote" | "gift_card";

interface EnquiryRecord {
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string | null;
  details: Record<string, unknown>;
}

function invalid(issues: unknown): never {
  throw new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.", {
    fields: issueFields(issues),
  });
}

/** Validates a form body (without the honeypot field) into the columns of `enquiries`. */
export function toEnquiry(kind: EnquiryKind, body: Record<string, unknown>): EnquiryRecord {
  switch (kind) {
    case "contact": {
      const parsed = contactSchema.strict().safeParse(body);
      if (!parsed.success) invalid(parsed.error.issues);
      const d = parsed.data;
      return {
        name: d.name,
        email: d.email.toLowerCase(),
        phone: d.phone || null,
        subject: d.subject,
        message: d.message,
        details: {},
      };
    }
    case "business_quote": {
      const parsed = quoteSchema.strict().safeParse(body);
      if (!parsed.success) invalid(parsed.error.issues);
      const d = parsed.data;
      return {
        name: d.contact,
        email: d.email.toLowerCase(),
        phone: d.phone,
        subject: `Offerteaanvraag ${d.company}`,
        message: d.information || null,
        details: {
          company: d.company,
          count: d.count,
          vehicle: d.vehicle,
          services: d.services,
          frequency: d.frequency,
        },
      };
    }
    case "gift_card": {
      const shape = giftCardInput.safeParse(body);
      if (!shape.success) invalid(shape.error.issues);
      const { amountCents, phone, ...rest } = shape.data;
      const parsed = giftSchema.safeParse({ ...rest, amount: amountCents / 100 });
      if (!parsed.success) invalid(parsed.error.issues);
      const d = parsed.data;
      return {
        name: d.sender,
        email: d.email.toLowerCase(),
        phone: phone?.trim() || null,
        subject: `Cadeaubon van € ${String(amountCents / 100).replace(".", ",")}`,
        message: d.message || null,
        details: { amountCents, recipient: d.recipient, sender: d.sender },
      };
    }
  }
}

const fingerprintOf = (kind: EnquiryKind, body: unknown) =>
  createHash("sha256")
    .update(JSON.stringify([kind, body]))
    .digest("hex");

/**
 * Stores an enquiry exactly once per Idempotency-Key. Concurrent requests with the same key
 * wait on the primary key and then receive the stored response.
 */
export async function submitEnquiry(
  db: Database,
  kind: EnquiryKind,
  body: Record<string, unknown>,
  context: { idempotencyKey: string; principal: Principal; now?: Date },
): Promise<{ replayed: boolean; data: Record<string, unknown> }> {
  const record = toEnquiry(kind, body);
  const fingerprint = fingerprintOf(kind, body);
  const scope = `enquiry:${kind}`;
  const now = context.now ?? new Date();

  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({ key: context.idempotencyKey, scope, fingerprint })
      .onConflictDoNothing({ target: idempotencyKeys.key })
      .returning({ key: idempotencyKeys.key });
    if (inserted.length === 0) {
      const [existing] = await tx
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, context.idempotencyKey));
      if (
        !existing ||
        existing.scope !== scope ||
        existing.fingerprint !== fingerprint ||
        !existing.response
      ) {
        throw new ApiError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Deze Idempotency-Key werd al gebruikt voor een andere aanvraag. Gebruik een nieuwe sleutel.",
        );
      }
      return { replayed: true, data: existing.response as Record<string, unknown> };
    }

    const reference = await nextEnquiryReference(tx, now);
    const customerId = context.principal.kind === "customer" ? context.principal.customerId : null;
    const [row] = await tx
      .insert(enquiries)
      .values({ reference, type: kind, ...record, customerId })
      .returning({
        id: enquiries.id,
        reference: enquiries.reference,
        status: enquiries.status,
        createdAt: enquiries.createdAt,
      });
    if (!row) throw new Error("Insert returned no row");
    await enqueueEnquiryEmails(tx, row.id, kind);
    const data = {
      reference: row.reference,
      type: kind,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      message: "Bedankt, we hebben je bericht ontvangen. We antwoorden zo snel mogelijk.",
    };
    await tx
      .update(idempotencyKeys)
      .set({ response: data })
      .where(eq(idempotencyKeys.key, context.idempotencyKey));
    return { replayed: false, data };
  });
}

async function nextEnquiryReference(tx: Executor, now: Date) {
  const [settings] = await tx
    .select({ timezone: businessSettings.timezone })
    .from(businessSettings);
  const result = await tx.execute<{ value: string }>(
    sql`SELECT nextval('app.enquiry_reference_seq')::text AS value`,
  );
  const value = result.rows[0]?.value;
  if (!value) throw new Error("enquiry_reference_seq returned nothing");
  return `AV-${localDate(now, settings?.timezone ?? "Europe/Brussels").slice(0, 4)}-${value.padStart(5, "0")}`;
}
