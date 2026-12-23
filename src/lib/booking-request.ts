import {
  euros,
  linePrice,
  totalDuration,
  type BookingLocation,
  type BookingModel,
  type BookingQuote,
  type VehicleId,
  type ZoneId,
} from "./booking";
import {
  bookingCustomerSchema,
  dateSchema,
  fieldErrors,
  type BookingCustomer,
} from "./demo-validation";
import type { OwnProfile } from "./account-api";
import { regionDirectory } from "./regions";
import type { MessageField } from "./site";

/** The detailcenter address shown in summaries; comes from the live business settings. */
export type CenterAddress = { street: string; postcode: string; city: string };

/*
 * Every function that needs services, prices or zones takes the live booking model (F4.7):
 * the catalogue comes from the API, so nothing here holds a copy of a price or a zone.
 */

/**
 * A detailing request as the customer composes it. Date and period are preferences only:
 * there is no availability check yet, so nothing in this draft is a reserved slot.
 */
export type PreferredPeriod = "voormiddag" | "namiddag" | "geen-voorkeur";

export const preferredPeriods: { id: PreferredPeriod; label: string; hint: string }[] = [
  { id: "voormiddag", label: "Voormiddag", hint: "Liefst voor de middag" },
  { id: "namiddag", label: "Namiddag", hint: "Liefst na de middag" },
  { id: "geen-voorkeur", label: "Geen voorkeur", hint: "Elk moment van de dag" },
];

export type BookingDraft = {
  location: BookingLocation | "";
  postcode: string;
  street: string;
  city: string;
  vehicle: VehicleId | "";
  vehicleModel: string;
  serviceIds: string[];
  /** Covered, dust-free garage on location: null = not answered yet. */
  garage: boolean | null;
  date: string;
  alternativeDate: string;
  period: PreferredPeriod;
  customer: BookingCustomer;
};

export const emptyCustomer: BookingCustomer = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  notes: "",
};

export const emptyDraft: BookingDraft = {
  location: "",
  postcode: "",
  street: "",
  city: "",
  vehicle: "",
  vehicleModel: "",
  serviceIds: [],
  garage: null,
  date: "",
  alternativeDate: "",
  period: "geen-voorkeur",
  customer: emptyCustomer,
};

export const bookingSteps = [
  { id: "locatie", label: "Locatie", title: "Waar mogen we je wagen verzorgen?" },
  { id: "voertuig", label: "Voertuig", title: "Welke wagen mogen we behandelen?" },
  { id: "behandeling", label: "Behandeling", title: "Kies je behandeling." },
  { id: "moment", label: "Moment", title: "Wanneer past het jou?" },
  { id: "gegevens", label: "Gegevens", title: "Hoe bereiken we je?" },
  { id: "overzicht", label: "Overzicht", title: "Controleer je aanvraag." },
] as const;

export const LAST_STEP = bookingSteps.length - 1;

/** Furthest preferred date the form accepts: one year ahead. */
export function latestPreferredDate(today: string) {
  const d = new Date(`${today}T12:00:00`);
  d.setFullYear(d.getFullYear() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const zoneFor = (model: BookingModel, draft: BookingDraft): ZoneId | "" =>
  draft.location === "Op locatie" ? model.suggestZone(draft.postcode) : "";

/** Municipality from the regional directory for a postcode, when we know it. */
export const municipalityFor = (postcode: string) =>
  regionDirectory.find((region) => region.postcode === postcode)?.name ?? "";

export function quoteForDraft(model: BookingModel, draft: BookingDraft): BookingQuote | null {
  if (!draft.location || !draft.vehicle) return null;
  return model.bookingQuote(draft.serviceIds, draft.vehicle, draft.location, zoneFor(model, draft));
}

export type StepField =
  | "location"
  | "postcode"
  | "street"
  | "city"
  | "vehicle"
  | "vehicleModel"
  | "garage"
  | "services"
  | "date"
  | "alternativeDate"
  | "period"
  | keyof BookingCustomer;
export type StepErrors = Partial<Record<StepField, string>>;

function dateError(value: string, today: string, label: string) {
  if (!dateSchema.safeParse(value).success) return `Kies een geldige ${label}.`;
  if (value < today) return `Een ${label} kan niet in het verleden liggen.`;
  if (value > latestPreferredDate(today)) return `Kies een ${label} binnen het komende jaar.`;
  return "";
}

/** Field errors for one step; an empty object means the step is complete. */
export function stepErrors(
  model: BookingModel,
  draft: BookingDraft,
  step: number,
  today: string,
): StepErrors {
  const errors: StepErrors = {};
  if (step === 0) {
    if (!draft.location) errors.location = "Kies waar de behandeling plaatsvindt.";
    if (draft.location === "Op locatie") {
      if (!/^\d{4}$/.test(draft.postcode))
        errors.postcode = "Vul een geldige Belgische postcode in (4 cijfers).";
      else if (model.outsideServiceArea(draft.postcode))
        errors.postcode =
          "Deze postcode valt buiten onze vaste zones. Neem contact op, dan bekijken we samen wat mogelijk is.";
      if (draft.street.length > 120) errors.street = "Gebruik maximaal 120 tekens.";
      if (draft.city.length > 80) errors.city = "Gebruik maximaal 80 tekens.";
    }
  }
  if (step === 1) {
    if (!draft.vehicle) errors.vehicle = "Kies het type voertuig.";
    else if (!model.vehicles.some((v) => v.id === draft.vehicle))
      errors.vehicle = "Dit voertuigtype is niet meer beschikbaar. Kies opnieuw.";
    if (draft.vehicleModel.length > 100) errors.vehicleModel = "Gebruik maximaal 100 tekens.";
  }
  if (step === 2 && (!draft.location || !draft.vehicle))
    errors.services = "Kies eerst de locatie en het voertuig.";
  if (step === 2 && draft.location && draft.vehicle) {
    const coating = draft.serviceIds.some((id) => model.services.find((s) => s.id === id)?.coating);
    if (draft.location === "Op locatie" && draft.garage === null && coating)
      errors.garage = "Laat ons weten of er een overdekte, stofvrije garage is.";
    const unknown = draft.serviceIds.filter(
      (id) => !model.bookableServices.some((s) => s.id === id),
    );
    const problems = model.serviceErrors(
      draft.serviceIds,
      draft.vehicle,
      draft.location,
      draft.garage === true,
    );
    if (unknown.length)
      problems.unshift(
        "Een gekozen behandeling is niet meer online beschikbaar. Pas je keuze aan.",
      );
    if (problems.length) errors.services = problems.join(" ");
  }
  if (step === 3) {
    const main = dateError(draft.date, today, "voorkeursdatum");
    if (main) errors.date = main;
    if (draft.alternativeDate) {
      const alt = dateError(draft.alternativeDate, today, "alternatieve datum");
      if (alt) errors.alternativeDate = alt;
      else if (draft.alternativeDate === draft.date)
        errors.alternativeDate = "Kies een andere datum dan je eerste voorkeur.";
    }
    if (!preferredPeriods.some((p) => p.id === draft.period))
      errors.period = "Kies een voorkeursperiode.";
  }
  if (step === 4)
    Object.assign(errors, fieldErrors(bookingCustomerSchema.safeParse(draft.customer)));
  return errors;
}

/** First step that still has errors, or -1 when the whole request is complete. */
export function firstIncompleteStep(model: BookingModel, draft: BookingDraft, today: string) {
  for (let step = 0; step < LAST_STEP; step++) {
    if (Object.keys(stepErrors(model, draft, step, today)).length) return step;
  }
  return -1;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : "";

/**
 * Rebuilds a draft from sessionStorage; anything unexpected falls back to the empty draft. With
 * `vehicleIds` (the live catalogue) a vehicle category that no longer exists is dropped.
 */
export function restoreDraft(raw: string | null, vehicleIds?: readonly string[]): BookingDraft {
  if (!raw) return emptyDraft;
  let data: Partial<Record<keyof BookingDraft, unknown>>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyDraft;
    data = parsed as Partial<Record<keyof BookingDraft, unknown>>;
  } catch {
    return emptyDraft;
  }
  const customer = (
    data.customer && typeof data.customer === "object" ? data.customer : {}
  ) as Partial<Record<keyof BookingCustomer, unknown>>;
  return {
    location:
      data.location === "Detailcenter" || data.location === "Op locatie" ? data.location : "",
    postcode: text(data.postcode, 12).replace(/\D/g, "").slice(0, 4),
    street: text(data.street, 120),
    city: text(data.city, 80),
    vehicle:
      typeof data.vehicle === "string" &&
      /^[a-z0-9-]{1,64}$/.test(data.vehicle) &&
      (!vehicleIds || vehicleIds.includes(data.vehicle))
        ? (data.vehicle as VehicleId)
        : "",
    vehicleModel: text(data.vehicleModel, 100),
    serviceIds: Array.isArray(data.serviceIds)
      ? data.serviceIds.filter((id): id is string => typeof id === "string").slice(0, 20)
      : [],
    garage: typeof data.garage === "boolean" ? data.garage : null,
    date: text(data.date, 10),
    alternativeDate: text(data.alternativeDate, 10),
    period: preferredPeriods.some((p) => p.id === data.period)
      ? (data.period as PreferredPeriod)
      : "geen-voorkeur",
    customer: {
      firstName: text(customer.firstName, 60),
      lastName: text(customer.lastName, 80),
      email: text(customer.email, 255),
      phone: text(customer.phone, 30),
      notes: text(customer.notes, 1000),
    },
  };
}

/** Fills empty customer fields from a signed-in profile (later: Clerk). Typed values are never overwritten. */
export function prefillCustomer(
  customer: BookingCustomer,
  profile: Partial<BookingCustomer> | undefined,
): BookingCustomer {
  if (!profile) return customer;
  const next = { ...customer };
  for (const key of Object.keys(emptyCustomer) as (keyof BookingCustomer)[]) {
    const value = profile[key];
    if (!next[key].trim() && typeof value === "string") next[key] = value;
  }
  return next;
}

export function formatDate(value: string) {
  if (!value) return "";
  return new Date(`${value}T12:00:00`).toLocaleDateString("nl-BE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function locationLabel(draft: BookingDraft, center: CenterAddress) {
  if (draft.location === "Detailcenter")
    return `Detailcenter · ${center.street}, ${center.postcode} ${center.city}`;
  if (draft.location !== "Op locatie") return "";
  const place = draft.city.trim() || municipalityFor(draft.postcode);
  const address = [draft.street.trim(), [draft.postcode, place].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return `Op locatie · ${address}`;
}

/** Headline price text for summaries: exact, "vanaf", or an honest "op aanvraag". */
export function totalLabel(quote: BookingQuote | null) {
  if (!quote || quote.kind === "empty") return "Nog geen behandeling gekozen";
  if (quote.kind === "on-request") return "Op aanvraag";
  if (quote.kind === "zone-missing") return "Afhankelijk van je postcode";
  return `${quote.kind === "from" ? "Vanaf " : ""}${euros(quote.total ?? 0)}`;
}

export function travelLabel(model: BookingModel, draft: BookingDraft, quote: BookingQuote | null) {
  if (draft.location !== "Op locatie") return "Geen verplaatsing";
  const zone = model.zones.find((z) => z.id === zoneFor(model, draft));
  if (!zone) return "Volgt na je postcode";
  return zone.fee === 0
    ? `${zone.name} · geen toeslag`
    : `${zone.name} · + ${euros(quote?.travelFee ?? zone.fee)}`;
}

/** Readable "label: value" summary of a completed request (preferences, never a confirmed slot). */
export function requestFields(
  model: BookingModel,
  draft: BookingDraft,
  center: CenterAddress,
): MessageField[] {
  const quote = quoteForDraft(model, draft);
  const vehicle = model.vehicles.find((v) => v.id === draft.vehicle)?.name ?? "";
  const period = preferredPeriods.find((p) => p.id === draft.period)?.label ?? "";
  const duration =
    draft.vehicle && draft.location
      ? totalDuration(draft.serviceIds, draft.vehicle, undefined, draft.location)
      : null;
  return [
    ["Locatie", locationLabel(draft, center)],
    ["Voertuig", [vehicle, draft.vehicleModel.trim()].filter(Boolean).join(" · ")],
    [
      "Behandelingen",
      (quote?.lines ?? []).map((line) => `${line.service.name} (${linePrice(line)})`).join("; "),
    ],
    [
      "Coating in overdekte, stofvrije garage",
      draft.location === "Op locatie" && draft.garage !== null ? (draft.garage ? "Ja" : "Nee") : "",
    ],
    ["Verplaatsing", travelLabel(model, draft, quote)],
    ["Prijsindicatie (incl. btw)", totalLabel(quote)],
    ["Voorkeursdatum", formatDate(draft.date)],
    ["Alternatieve datum", formatDate(draft.alternativeDate)],
    ["Voorkeursperiode", period],
    [
      "Behandelingsduur",
      duration === null ? "Nog te bepalen door Autowascenter" : `${duration} minuten`,
    ],
    ["Naam", `${draft.customer.firstName.trim()} ${draft.customer.lastName.trim()}`.trim()],
    ["E-mail", draft.customer.email],
    ["Telefoon", draft.customer.phone],
    ["Opmerkingen", draft.customer.notes],
  ];
}

// ---- F4.12: the signed-in customer's profile and drafts per user ---------------------------------

/** The parts of GET /api/v1/me the wizard uses (see OwnProfile in account-api.ts). */
export type BookingProfile = Pick<
  OwnProfile,
  | "firstName"
  | "lastName"
  | "email"
  | "phone"
  | "accountType"
  | "onboardingCompleted"
  | "company"
  | "companyActive"
  | "billingAddress"
  | "serviceAddress"
  | "missing"
>;

/** What the wizard takes over from a profile: contact details and the default service address. */
export type ProfilePrefill = {
  customer: Pick<BookingCustomer, "firstName" | "lastName" | "email" | "phone">;
  /** The default service address, only when it is a Belgian address the wizard can quote. */
  address: { postcode: string; street: string; city: string } | null;
};

export function profilePrefill(profile: BookingProfile): ProfilePrefill {
  const service = profile.serviceAddress;
  const usable = service && service.country === "BE" && /^\d{4}$/.test(service.postcode);
  return {
    customer: {
      firstName: profile.firstName ?? "",
      lastName: profile.lastName ?? "",
      email: profile.email,
      phone: profile.phone ?? "",
    },
    // Never the billing address: that one is for invoices, not where the work happens.
    address: usable
      ? {
          postcode: service.postcode,
          street: `${service.street} ${service.houseNumber}${service.box ? ` bus ${service.box}` : ""}`,
          city: service.city,
        }
      : null,
  };
}

/** Same profile values (to notice a profile that changed after it was taken over). */
export const samePrefill = (a: ProfilePrefill, b: ProfilePrefill) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Takes a profile over into a draft without overwriting anything: only empty contact fields are
 * filled, and the service address only when no address was entered at all. The e-mail address is
 * the account's own (Clerk-verified) address: the API stores that one for a signed-in booker.
 */
export function applyProfile(draft: BookingDraft, prefill: ProfilePrefill): BookingDraft {
  const customer = { ...draft.customer };
  for (const key of ["firstName", "lastName", "phone"] as const) {
    if (!customer[key].trim() && prefill.customer[key]) customer[key] = prefill.customer[key];
  }
  customer.email = prefill.customer.email;
  const noAddress = !draft.postcode && !draft.street.trim() && !draft.city.trim();
  return {
    ...draft,
    customer,
    ...(noAddress && prefill.address ? prefill.address : {}),
  };
}

/** The customer's explicit choice to take over a changed profile again (contact + service address). */
export function overwriteWithProfile(draft: BookingDraft, prefill: ProfilePrefill): BookingDraft {
  return {
    ...draft,
    customer: { ...draft.customer, ...prefill.customer },
    ...(prefill.address ?? {}),
  };
}

/** Whether the draft's address is the default service address of the account. */
export const usesServiceAddress = (draft: BookingDraft, prefill: ProfilePrefill | null) =>
  Boolean(
    prefill?.address &&
    draft.postcode === prefill.address.postcode &&
    draft.street.trim() === prefill.address.street &&
    draft.city.trim() === prefill.address.city,
  );

/**
 * A stored draft belongs to whoever composed it: a guest (null) or one Clerk user. It is kept in
 * sessionStorage only (one tab, gone when the tab closes).
 */
export function serializeDraft(draft: BookingDraft, owner: string | null) {
  return JSON.stringify({ v: 2, owner, draft });
}

/**
 * Restores a stored draft for the current visitor. A guest draft carries over when the guest signs
 * in (the sign-in redirect must not lose the request); a draft of another account, or of an
 * account that signed out, is never shown: `discarded` tells the caller to remove it.
 */
export function restoreStoredDraft(
  raw: string | null,
  owner: string | null,
  vehicleIds?: readonly string[],
): { draft: BookingDraft; restored: boolean; discarded: boolean } {
  if (!raw) return { draft: emptyDraft, restored: false, discarded: false };
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return { draft: emptyDraft, restored: false, discarded: true };
  }
  const versioned =
    stored && typeof stored === "object" && (stored as { v?: unknown }).v === 2
      ? (stored as { owner?: unknown; draft?: unknown })
      : null;
  // A draft from before F4.12 has no owner: it was composed as a guest.
  const storedOwner =
    versioned && typeof versioned.owner === "string" && versioned.owner ? versioned.owner : null;
  if (storedOwner !== null && storedOwner !== owner)
    return { draft: emptyDraft, restored: false, discarded: true };
  const draft = restoreDraft(
    JSON.stringify(versioned ? versioned.draft : stored) ?? null,
    vehicleIds,
  );
  return { draft, restored: true, discarded: false };
}
