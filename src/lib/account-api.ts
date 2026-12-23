/**
 * Customer portal (F4.9): types and rules for /api/v1/me. Requests go through the same client as
 * the admin panel (src/lib/admin-api.ts, prefix "/api/v1/me"): fresh Clerk token, one retry on
 * 401, typed errors. The server decides what is the customer's own; nothing here is stored.
 */

export const ACCOUNT_API_PREFIX = "/api/v1/me";

export type OwnStatus =
  "requested" | "under_review" | "accepted" | "confirmed" | "completed" | "cancelled";

/** Customer-facing names of the statuses (the filter labels of "Mijn afspraken"). */
export const ownStatusLabel: Record<OwnStatus, string> = {
  requested: "Ontvangen",
  under_review: "In behandeling",
  accepted: "Aanvaard",
  confirmed: "Bevestigd",
  completed: "Afgewerkt",
  cancelled: "Geannuleerd",
};

export const ownStatusText: Record<OwnStatus, string> = {
  requested: "We hebben je aanvraag ontvangen en nemen contact met je op.",
  under_review: "We bekijken je aanvraag en nemen contact met je op.",
  accepted: "Je aanvraag is aanvaard. We spreken nog een definitief tijdstip met je af.",
  confirmed: "Je afspraak is definitief ingepland.",
  completed: "Deze behandeling is afgewerkt.",
  cancelled: "Deze aanvraag is geannuleerd.",
};

export const ownStatuses = Object.keys(ownStatusLabel) as OwnStatus[];
export const openStatuses: OwnStatus[] = ["requested", "under_review", "accepted"];

/** Mirror of the domain rule (packages/domain/src/booking-status.ts); the server decides. */
export const customerCanCancel = (status: string) => openStatuses.includes(status as OwnStatus);

export const confirmedCancelMessage =
  "Deze afspraak is definitief bevestigd. Neem contact met ons op om een annulering te bespreken.";

export interface OwnProfile {
  firstName: string | null;
  lastName: string | null;
  email: string;
  emailVerified: boolean;
  phone: string | null;
  version: number;
  createdAt: string;
  staffRole: "owner" | "staff" | null;
  account?: { outcome: string; claimedRequests: number };
}

export interface OwnBooking {
  reference: string;
  status: OwnStatus;
  location: "detailcenter" | "on_site";
  vehicleCategoryName: string;
  vehicleMakeModel: string | null;
  postcode: string | null;
  street: string | null;
  city: string | null;
  travelZoneName: string | null;
  preferredDate: string;
  alternativeDate: string | null;
  preferredPeriod: string;
  priceKind: "exact" | "from" | "on_request";
  totalCents: number | null;
  travelFeeCents: number;
  servicesSubtotalCents: number;
  finalPriceCents: number | null;
  customerAgreedAt: string | null;
  customerAgreedPriceCents: number | null;
  cancelledAt: string | null;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  version: number;
  createdAt: string;
  /** List only: names of the treatments and extra treatments. */
  services?: string[];
  extras?: string[];
}

export interface OwnBookingDetail extends OwnBooking {
  items: {
    service: string;
    name: string;
    priceKind: string;
    amountCents: number | null;
    role: "main" | "extra";
  }[];
  history: { fromStatus: string | null; toStatus: OwnStatus; actor: string; createdAt: string }[];
}

/**
 * The price to show: the agreed final price if there is one, else the indication from the
 * request. Never a confirmed amount that the server did not give.
 */
export function ownPrice(
  b: Pick<OwnBooking, "finalPriceCents" | "totalCents" | "priceKind" | "customerAgreedAt">,
) {
  if (b.finalPriceCents !== null)
    return {
      cents: b.finalPriceCents,
      label: b.customerAgreedAt ? "Overeengekomen eindprijs" : "Voorgestelde eindprijs",
      from: false,
    };
  if (b.totalCents === null || b.priceKind === "on_request")
    return { cents: null, label: "Prijs op aanvraag", from: false };
  return {
    cents: b.totalCents,
    label: "Prijsindicatie bij aanvraag",
    from: b.priceKind === "from",
  };
}

/** Counts for the dashboard. */
export function ownSummary(
  rows: Pick<OwnBooking, "status" | "scheduledStartAt">[],
  now = new Date(),
) {
  return {
    open: rows.filter((r) => openStatuses.includes(r.status)).length,
    confirmed: rows.filter(
      (r) => r.status === "confirmed" && r.scheduledStartAt && new Date(r.scheduledStartAt) >= now,
    ).length,
    total: rows.length,
  };
}
