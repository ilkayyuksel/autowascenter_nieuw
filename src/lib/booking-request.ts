import {
  euros,
  linePrice,
  type BookingLocation,
  type BookingModel,
  type BookingQuote,
  type VehicleId,
  type ZoneId,
} from "./booking";
import { bookingCustomerSchema, fieldErrors, type BookingCustomer } from "./demo-validation";
import { slotLabel } from "./availability";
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
 * A detailing request as the customer composes it. F4.16: the date and start time are chosen from
 * the start times the API calculated (GET /availability); the server checks them again and
 * reserves the slot when the request is sent. That is still not a confirmed appointment.
 */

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
  /** Calendar date (YYYY-MM-DD) whose start times are shown. */
  date: string;
  /** ISO start moment exactly as the API offered it; "" = no start time chosen. */
  slotStart: string;
  /** Total duration the API calculated for the chosen selection, for the summary only. */
  slotDuration: number | null;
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
  slotStart: "",
  slotDuration: null,
  customer: emptyCustomer,
};

/** Fields that decide which start times exist; changing one makes a chosen time invalid. */
export const planningFields = ["location", "postcode", "vehicle", "serviceIds", "garage"] as const;

/** Applies a change; a different selection clears the chosen date and start time (F4.16). */
export function withChange(previous: BookingDraft, patch: Partial<BookingDraft>): BookingDraft {
  const next = { ...previous, ...patch };
  const replanned = planningFields.some(
    (field) => JSON.stringify(previous[field]) !== JSON.stringify(next[field]),
  );
  return replanned ? { ...next, date: "", slotStart: "", slotDuration: null } : next;
}

export const bookingSteps = [
  { id: "locatie", label: "Locatie", title: "Waar mogen we je wagen verzorgen?" },
  { id: "voertuig", label: "Voertuig", title: "Welke wagen mogen we behandelen?" },
  { id: "behandeling", label: "Behandeling", title: "Kies je behandeling." },
  { id: "moment", label: "Moment", title: "Kies een datum en startuur." },
  { id: "gegevens", label: "Gegevens", title: "Hoe bereiken we je?" },
  { id: "overzicht", label: "Overzicht", title: "Controleer je aanvraag." },
] as const;

export const LAST_STEP = bookingSteps.length - 1;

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
  | "slot"
  | keyof BookingCustomer;
export type StepErrors = Partial<Record<StepField, string>>;

/**
 * Field errors for one step; an empty object means the step is complete. `offered` tells step 3
 * whether the chosen start time is among the API's current answer (undefined = not loaded yet;
 * the server checks again when the request is sent).
 */
export function stepErrors(
  model: BookingModel,
  draft: BookingDraft,
  step: number,
  // Kept for callers that pass the local date; start times come from the API (F4.16).
  _today: string,
  offered?: (startAt: string) => boolean,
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
    if (!draft.slotStart) errors.slot = "Kies een datum en een beschikbaar startuur.";
    else if (offered && !offered(draft.slotStart))
      errors.slot = "Dit startuur is niet meer beschikbaar. Kies een ander tijdstip.";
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
    date: /^\d{4}-\d{2}-\d{2}$/.test(text(data.date, 10)) ? text(data.date, 10) : "",
    // Only a well-formed moment survives; the wizard checks it against the API before using it.
    slotStart:
      typeof data.slotStart === "string" && !Number.isNaN(Date.parse(data.slotStart))
        ? data.slotStart.slice(0, 40)
        : "",
    slotDuration:
      typeof data.slotDuration === "number" &&
      Number.isInteger(data.slotDuration) &&
      data.slotDuration > 0
        ? data.slotDuration
        : null,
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

/** Readable "label: value" summary of a completed request (a chosen start time, never a confirmed one). */
export function requestFields(
  model: BookingModel,
  draft: BookingDraft,
  center: CenterAddress,
): MessageField[] {
  const quote = quoteForDraft(model, draft);
  const vehicle = model.vehicles.find((v) => v.id === draft.vehicle)?.name ?? "";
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
    [
      "Gekozen startuur (nog niet bevestigd)",
      draft.slotStart ? slotLabel(draft.slotStart, draft.slotDuration) : "",
    ],
    ["Behandelingsduur", draft.slotDuration === null ? "" : `${draft.slotDuration} minuten`],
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
