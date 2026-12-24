/**
 * Builds the message of an outbox job from the stored enquiry or booking request (F4.5). The
 * recipient is decided here and nowhere else:
 *   business → the fixed SMTP_NOTIFICATION_TO, with the customer's address as Reply-To;
 *   customer → the address stored with the request, without Reply-To (replies reach our mailbox).
 */
import { asc, eq } from "drizzle-orm";
import type { EmailConfig } from "../config/env.ts";
import type { Executor } from "../db/client.ts";
import { bookingRequestItems, bookingRequests, enquiries } from "../db/schema/index.ts";
import type { OutgoingMessage } from "./mailer.ts";
import type { ClaimedJob } from "./outbox.ts";
import { renderBooking, renderEnquiry, type BookingEmailData } from "./templates.ts";

export class SourceMissingError extends Error {
  constructor() {
    super("The request behind this e-mail no longer exists");
  }
}

export async function buildJobMessage(
  db: Executor,
  job: ClaimedJob,
  config: Pick<EmailConfig, "notificationTo">,
): Promise<OutgoingMessage> {
  let customerEmail: string;
  let rendered;
  if (job.enquiryId) {
    const [e] = await db.select().from(enquiries).where(eq(enquiries.id, job.enquiryId));
    if (!e) throw new SourceMissingError();
    customerEmail = e.email;
    rendered = renderEnquiry(job.template as Parameters<typeof renderEnquiry>[0], {
      type: e.type,
      reference: e.reference,
      name: e.name,
      email: e.email,
      phone: e.phone,
      subject: e.subject,
      message: e.message,
      details: (e.details ?? {}) as Record<string, unknown>,
      createdAt: e.createdAt,
    });
  } else if (job.bookingRequestId) {
    const [r] = await db
      .select()
      .from(bookingRequests)
      .where(eq(bookingRequests.id, job.bookingRequestId));
    if (!r) throw new SourceMissingError();
    const items = await db
      .select({
        name: bookingRequestItems.serviceName,
        role: bookingRequestItems.role,
        priceKind: bookingRequestItems.priceKind,
        amountCents: bookingRequestItems.amountCents,
      })
      .from(bookingRequestItems)
      .where(eq(bookingRequestItems.bookingRequestId, r.id))
      .orderBy(asc(bookingRequestItems.sortOrder));
    customerEmail = r.contactEmail;
    const data: BookingEmailData = {
      reference: r.reference,
      createdAt: r.createdAt,
      firstName: r.contactFirstName,
      lastName: r.contactLastName,
      email: r.contactEmail,
      phone: r.contactPhone,
      notes: r.notes,
      location: r.location,
      postcode: r.postcode,
      street: r.street,
      city: r.city,
      coveredGarage: r.coveredGarage,
      vehicleName: r.vehicleCategoryName,
      vehicleMakeModel: r.vehicleMakeModel,
      items,
      travelZone: r.travelZoneName,
      travelFeeCents: r.travelFeeCents,
      priceKind: r.priceKind,
      totalCents: r.totalCents,
      preferredDate: r.preferredDate,
      alternativeDate: r.alternativeDate,
      preferredPeriod: r.preferredPeriod,
      // A slot that was released (cancelled request) is never presented as reserved.
      reservedStartAt: r.status === "cancelled" ? null : r.scheduledStartAt,
      reservedEndAt: r.status === "cancelled" ? null : r.scheduledEndAt,
    };
    rendered = renderBooking(job.template as "booking_internal" | "booking_confirmation", data);
  } else {
    throw new SourceMissingError();
  }

  return job.audience === "business"
    ? { to: config.notificationTo, replyTo: customerEmail, ...rendered, messageId: job.messageId }
    : { to: customerEmail, replyTo: null, ...rendered, messageId: job.messageId };
}
