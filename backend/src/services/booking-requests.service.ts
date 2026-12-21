/**
 * Public booking requests. The server validates, resolves the zone, calculates the price and
 * stores request + item snapshots + first status event in one transaction (repository).
 * A request is never an appointment: no time slot is given or reserved.
 */
import type { Database } from "../db/client.ts";
import { ApiError, DomainError } from "../http/errors.ts";
import { createBookingRequest, getBookingRequest } from "../repositories/booking-requests.ts";
import type { Principal } from "../plugins/request-context.ts";
import type { BookingRequestInput } from "../schemas/public.ts";
import { presentQuote } from "./quote.service.ts";
import { enqueueBookingEmails } from "../email/outbox.ts";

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

export async function submitBookingRequest(
  db: Database,
  input: BookingRequestInput,
  context: {
    principal: Principal;
    idempotencyKey: string;
    /** Daily limit per client (HMAC subject); see http/abuse.ts. */
    dailyQuota?: { subject: string; max: number };
    now?: Date;
  },
) {
  // Only a verified session may link a request to a customer (F3). Never from the body.
  const customerId = context.principal.kind === "customer" ? context.principal.customerId : null;
  try {
    const created = await createBookingRequest(
      db,
      {
        customerId,
        contact: { ...input.customer, notes: input.notes ?? "" },
        location: input.location,
        ...(input.address?.postcode ? { postcode: input.address.postcode } : {}),
        ...(input.address?.street ? { street: input.address.street } : {}),
        ...(input.address?.city ? { city: input.address.city } : {}),
        coveredGarage: input.coveredGarage,
        vehicle: input.vehicle.category,
        ...(input.vehicle.makeModel ? { vehicleMakeModel: input.vehicle.makeModel } : {}),
        preferredDate: input.preference.date,
        ...(input.preference.alternativeDate
          ? { alternativeDate: input.preference.alternativeDate }
          : {}),
        preferredPeriod: input.preference.period,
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
    scheduled: null,
    message:
      "Je aanvraag is ontvangen. Dit is nog geen afspraak: we nemen contact met je op om de prijs, de datum en het uur samen vast te leggen.",
  };
}
