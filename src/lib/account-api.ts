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
  requested: "Aanvraag ontvangen",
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

export type AccountType = "individual" | "business";

export interface OwnAddress {
  street: string;
  houseNumber: string;
  box: string | null;
  postcode: string;
  city: string;
  country: string;
}

export interface OwnCompany {
  companyName: string;
  vatNumber: string | null;
  enterpriseNumber: string | null;
  billingEmail: string | null;
}

/** GET /me (F4.10): person, account type, company, default addresses; e-mail from Clerk. */
export interface OwnProfile {
  firstName: string | null;
  lastName: string | null;
  email: string;
  emailVerified: boolean;
  phone: string | null;
  accountType: AccountType | null;
  /** False until POST /me/onboarding stored the required data. */
  onboardingCompleted: boolean;
  /** Stored company details; they count only when `companyActive`. */
  company: OwnCompany | null;
  companyActive: boolean;
  billingAddress: OwnAddress | null;
  serviceAddress: OwnAddress | null;
  /** Fields still missing for a complete profile (see missingLabel). */
  missing: string[];
  version: number;
  createdAt: string;
  staffRole: "owner" | "staff" | null;
  emailSync?: "unchanged" | "synced" | "unverified" | "unavailable";
  account?: { outcome: string; claimedRequests: number };
}

export const accountTypeLabel: Record<AccountType, string> = {
  individual: "Particulier",
  business: "Bedrijf",
};

export const missingLabel: Record<string, string> = {
  firstName: "voornaam",
  lastName: "familienaam",
  phone: "gsm-nummer",
  accountType: "particulier of bedrijf",
  companyName: "bedrijfsnaam",
  vatNumber: "btw-nummer",
  billingAddress: "facturatieadres",
};

/** "Kerkstraat 12A bus 3, 9100 Sint-Niklaas" (+ the country outside Belgium). */
export function formatAddress(a: OwnAddress | null, countries: Record<string, string> = {}) {
  if (!a) return null;
  const line = `${a.street} ${a.houseNumber}${a.box ? ` bus ${a.box}` : ""}`;
  return `${line}, ${a.postcode} ${a.city}${a.country !== "BE" ? `, ${countries[a.country] ?? a.country}` : ""}`;
}

/** "BE0403170701" → "BE 0403.170.701"; other numbers as stored. */
export function formatVat(vat: string | null) {
  if (!vat) return null;
  const m = /^BE(\d{4})(\d{3})(\d{3})$/.exec(vat);
  return m ? `BE ${m[1]}.${m[2]}.${m[3]}` : vat;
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
  /** Treatment duration snapshot at submission (minutes); null = not configured. */
  totalDurationMinutes?: number | null;
  version: number;
  createdAt: string;
  /** List only: names of the treatments and extra treatments. */
  services?: string[];
  extras?: string[];
  /** F4.10 snapshot at submission (unchanged by later profile edits). */
  customerAccountType?: AccountType | null;
  companyName?: string | null;
  vatNumber?: string | null;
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
