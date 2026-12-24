/**
 * Public booking requests. The server validates, resolves the zone, calculates the price, checks
 * the chosen start time again and stores request + reserved slot + item snapshots + first status
 * event in one transaction (repository). F4.16: the chosen start time is reserved for this request
 * while it is active, but it is not a confirmed appointment: staff still confirm price and time.
 */
import type { Database } from "../db/client.ts";
import { ApiError, DomainError } from "../http/errors.ts";
import { createBookingRequest, getBookingRequest } from "../repositories/booking-requests.ts";
import type { Principal } from "../plugins/request-context.ts";
import type { BookingRequestInput } from "../schemas/public.ts";
import { presentQuote } from "./quote.service.ts";
import { enqueueBookingEmails } from "../email/outbox.ts";
import type { IdentityProvider } from "../auth/identity.ts";
import { resolveCustomerAccount } from "./customer-account.service.ts";

/** Identical submissions within this window are refused as duplicates (security doc §5.2). */
export const DUPLICATE_WINDOW_MINUTES = 10;

export const statusLabels = {
  requested: "Ontvangen",
  under_review: "In behandeling",
  accepted: "Aanvaard",
  confirmed: "Bevestigd",
  completed: "Afgewerkt",
  cancelled: "Geannuleerd",
} as const;

/**
 * F4.12: the customer record a signed-in booker submits as, or null for a guest. Every signed-in
 * kind counts (customer, owner, staff, a new user): the record is resolved from the verified Clerk
 * session through the one linking rule of the portal (resolveCustomerAccount: verified primary
 * e-mail only, no blind merge, advisory locks against parallel provisioning). Staff rights play no
 * part: the booker acts as a customer, and no staff row is ever read for rights or written here.
 * The registration must be complete, so that account type, company and billing details exist.
 */
export async function bookingCustomer(
  db: Database,
  identity: IdentityProvider | null,
  principal: Principal,
  requestId?: string,
): Promise<{ customerId: string; email: string } | null> {
  if (principal.kind === "guest") return null;
  const { customer } = await resolveCustomerAccount(db, identity, principal, {
    ...(requestId ? { requestId } : {}),
  });
  if (!customer.onboardingCompletedAt) {
    throw new DomainError("PROFILE_INCOMPLETE", "Customer registration is not completed");
  }
  return { customerId: customer.id, email: customer.email };
}

export async function submitBookingRequest(
  db: Database,
  input: BookingRequestInput,
  context: {
    principal: Principal;
    /** Clerk Backend API, to link or create the record of a signed-in booker (F4.12). */
    identity?: IdentityProvider | null;
    requestId?: string;
    idempotencyKey: string;
    /** Daily limit per client (HMAC subject); see http/abuse.ts. */
    dailyQuota?: { subject: string; max: number };
    now?: Date;
  },
) {
  // Only a verified session may link a request to a customer (F3). Never from the body: the
  // schema refuses unknown fields such as customerId or clerkUserId.
  const account = await bookingCustomer(
    db,
    context.identity ?? null,
    context.principal,
    context.requestId,
  );
  const customerId = account?.customerId ?? null;
  try {
    const created = await createBookingRequest(
      db,
      {
        customerId,
        // Name and phone may differ for this one request; the e-mail address of a signed-in booker
        // is always the verified address of their account (Clerk is its source).
        contact: {
          ...input.customer,
          ...(account ? { email: account.email } : {}),
          notes: input.notes ?? "",
        },
        location: input.location,
        ...(input.address?.postcode ? { postcode: input.address.postcode } : {}),
        ...(input.address?.street ? { street: input.address.street } : {}),
        ...(input.address?.city ? { city: input.address.city } : {}),
        coveredGarage: input.coveredGarage,
        vehicle: input.vehicle.category,
        ...(input.vehicle.makeModel ? { vehicleMakeModel: input.vehicle.makeModel } : {}),
        slotStartAt: input.slot.startAt,
        services: input.services,
        idempotencyKey: context.idempotencyKey,
        source: "web",
      },
      context.now ?? new Date(),
      {
        expectedTotalCents: input.expectedTotalCents,
        duplicateWindowMinutes: DUPLICATE_WINDOW_MINUTES,
        // Internal notification + customer confirmation, committed with the request (F4.5).
        afterCreate: (tx, request) => enqueueBookingEmails(tx, request.id),
        ...(context.dailyQuota ? { dailyQuota: context.dailyQuota } : {}),
      },
    );
    const view = await presentBookingRequest(db, created.id);
    return { created, view };
  } catch (error) {
    if (error instanceof DomainError && error.code === "PRICE_CHANGED") {
      const details = error.details as {
        expectedTotalCents: number | null;
        quote: Parameters<typeof presentQuote>[0];
      };
      throw new ApiError(
        409,
        "PRICE_CHANGED",
        "De prijs is gewijzigd sinds je de indicatie bekeek. Controleer de nieuwe prijs en bevestig opnieuw.",
        {
          extra: {
            expectedTotalCents: details.expectedTotalCents,
            quote: presentQuote(details.quote),
          },
        },
      );
    }
    throw error;
  }
}

/** The customer-facing view of a stored request (also used for idempotent replays). */
export async function presentBookingRequest(db: Database, id: string) {
  const stored = await getBookingRequest(db, id);
  if (!stored) throw new ApiError(404, "NOT_FOUND", "Niet gevonden.");
  const { request, items } = stored;
  return {
    reference: request.reference,
    status: request.status,
    statusLabel: statusLabels[request.status],
    createdAt: request.createdAt.toISOString(),
    location: request.location,
    address:
      request.location === "on_site"
        ? { postcode: request.postcode, street: request.street, city: request.city }
        : null,
    vehicle: { name: request.vehicleCategoryName, makeModel: request.vehicleMakeModel },
    items: items.map((item) => ({
      service: item.serviceSlug,
      name: item.serviceName,
      role: item.role,
      priceKind: item.priceKind,
      amountCents: item.amountCents,
    })),
    pricing: {
      servicesSubtotalCents: request.servicesSubtotalCents,
      travelZone: request.travelZoneName,
      travelFeeCents: request.travelFeeCents,
      priceKind: request.priceKind,
      totalCents: request.totalCents,
      vatIncluded: true,
    },
    preference: {
      date: request.preferredDate,
      alternativeDate: request.alternativeDate,
      period: request.preferredPeriod,
    },
    /** F4.16: the start time reserved for this request; not a confirmed appointment. */
    reservedSlot:
      request.scheduledStartAt && request.scheduledEndAt && request.status !== "cancelled"
        ? {
            startAt: request.scheduledStartAt.toISOString(),
            endAt: request.scheduledEndAt.toISOString(),
            durationMinutes: request.totalDurationMinutes,
          }
        : null,
    scheduled:
      request.status === "confirmed" && request.scheduledStartAt && request.scheduledEndAt
        ? {
            startAt: request.scheduledStartAt.toISOString(),
            endAt: request.scheduledEndAt.toISOString(),
          }
        : null,
    message: request.scheduledStartAt
      ? "Je aanvraag is ontvangen en het gekozen tijdstip is voor je gereserveerd. Dit is nog geen definitief bevestigde afspraak: we bevestigen de prijs en het tijdstip persoonlijk."
      : "Je aanvraag is ontvangen. Dit is nog geen afspraak: we nemen contact met je op om de prijs, de datum en het uur samen vast te leggen.",
  };
}
