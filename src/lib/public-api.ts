/**
 * Public form submissions to the Fastify API (F4.5). The website stores nothing itself and never
 * sends mail: the API validates, stores the request and queues the e-mails. A form shows success
 * only after the API answered 200/201 with the stored request.
 *
 * Every submission carries:
 * - an Idempotency-Key, kept while the same payload is retried (a lost answer can be retried
 *   without creating a second request) and renewed when the payload changes;
 * - the signed start token from POST /api/v1/form-tokens (minimum fill time, checked by the API);
 * - the empty honeypot field `website`.
 */
import { toLocationType, type BookingQuote } from "./booking";
import type { BookingDraft } from "./booking-request";

export type FormName = "booking-request" | "contact" | "business-quote" | "gift-card";

export const formPaths: Record<FormName, string> = {
  "booking-request": "/api/v1/booking-requests",
  contact: "/api/v1/enquiries/contact",
  "business-quote": "/api/v1/enquiries/business-quote",
  "gift-card": "/api/v1/enquiries/gift-card",
};

/** The server's own price calculation, as sent with 409 PRICE_CHANGED. */
export interface ServerQuote {
  priceKind: "exact" | "from" | "on_request";
  totalCents: number | null;
  travelFeeCents: number | null;
  lines: { name: string; amountCents: number | null; priceKind: string }[];
}

export type SubmitResult =
  | { kind: "stored"; reference: string | null; replayed: boolean; data: Record<string, unknown> }
  | { kind: "invalid"; message: string; fields: Record<string, string> }
  | { kind: "price-changed"; message: string; quote: ServerQuote }
  /** F4.16: the chosen start time was taken meanwhile; nothing was stored. */
  | { kind: "slot-unavailable"; message: string }
  | { kind: "duplicate"; message: string; reference: string | null }
  | { kind: "form-check"; message: string }
  | { kind: "key-conflict"; message: string }
  | { kind: "rate-limited"; message: string }
  | { kind: "session-expired"; message: string }
  /** F4.12: a signed-in booker whose registration is not completed yet; nothing was stored. */
  | { kind: "profile-incomplete"; message: string }
  /** F4.12: the account cannot be used (e-mail address not verified, account blocked). */
  | { kind: "account"; message: string }
  | { kind: "unavailable"; message: string };

export const sessionExpiredMessage =
  "Je sessie is verlopen. Je aanvraag is niet verstuurd. Log opnieuw in of vernieuw de pagina en probeer het opnieuw.";

/**
 * F4.14: the API answers once the request is stored; the confirmation mail is sent later by the
 * e-mail worker and may not have left (or may fail). Never claim that it was sent.
 */
export const storedNotice =
  "Je aanvraag is bij ons opgeslagen. Bewaar deze referentie: zo vinden we je aanvraag meteen terug, ook als je (nog) geen bevestigingsmail ontvangen hebt.";

export const unavailableMessage =
  "Je aanvraag kon niet worden verstuurd en is niet opgeslagen. Controleer je verbinding en probeer het opnieuw, of bel ons.";

export async function requestFormToken(
  apiOrigin: string,
  form: FormName,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${apiOrigin}/api/v1/form-tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ form }),
      credentials: "omit",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { data?: { formToken?: unknown } };
    return typeof json.data?.formToken === "string" ? json.data.formToken : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** Sends one form; never throws. Only `stored` means the API saved the request. */
export async function submitPublicForm(
  apiOrigin: string,
  form: FormName,
  body: Record<string, unknown>,
  options: {
    idempotencyKey: string;
    formToken: string | null;
    /**
     * Clerk session token of a signed-in visitor (F4.7): the API then links the request to the
     * customer record of that user, also for owner and staff (F4.12). Guests send none.
     */
    sessionToken?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<SubmitResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${apiOrigin}${formPaths[form]}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "idempotency-key": options.idempotencyKey,
        ...(options.sessionToken ? { authorization: `Bearer ${options.sessionToken}` } : {}),
      },
      // `website` is the honeypot: empty unless a bot filled the hidden field.
      body: JSON.stringify({
        website: "",
        ...body,
        ...(options.formToken ? { formToken: options.formToken } : {}),
      }),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    return { kind: "unavailable", message: unavailableMessage };
  }
  let json: { data?: Record<string, unknown>; error?: Record<string, unknown> } = {};
  try {
    json = (await response.json()) as typeof json;
  } catch {
    /* an answer without JSON is handled below as unavailable */
  }
  if ((response.status === 200 || response.status === 201) && json.data) {
    const reference = str(json.data["reference"]) || null;
    return { kind: "stored", reference, replayed: response.status === 200, data: json.data };
  }
  const error = json.error ?? {};
  const code = str(error["code"]);
  const message = str(error["message"]);
  if (response.status === 401) return { kind: "session-expired", message: sessionExpiredMessage };
  if (response.status === 400) {
    const fields = (error["fields"] ?? {}) as Record<string, string>;
    return { kind: "invalid", message: message || "Controleer de ingevulde gegevens.", fields };
  }
  if (response.status === 409 && code === "PRICE_CHANGED" && error["quote"]) {
    return { kind: "price-changed", message, quote: error["quote"] as ServerQuote };
  }
  // F4.17: too little travel time to a neighbouring appointment is, for the customer, simply a
  // start time that is no longer available: same notice, fresh start times, data kept.
  if (
    response.status === 409 &&
    (code === "SLOT_UNAVAILABLE" || code === "TRAVEL_BUFFER_CONFLICT")
  ) {
    return {
      kind: "slot-unavailable",
      message:
        message ||
        "Dit tijdstip is net niet meer beschikbaar. Kies een ander startuur; je gegevens blijven bewaard.",
    };
  }
  if (response.status === 409 && code === "PROFILE_INCOMPLETE") {
    return {
      kind: "profile-incomplete",
      message:
        message || "Vervolledig eerst je profiel in Mijn account. Je aanvraag blijft bewaard.",
    };
  }
  if (response.status === 403) {
    return {
      kind: "account",
      message:
        message ||
        "Je account kan nu niet gebruikt worden voor een aanvraag. Controleer Mijn account.",
    };
  }
  if (response.status === 409 && code === "DUPLICATE_REQUEST") {
    return { kind: "duplicate", message, reference: str(error["reference"]) || null };
  }
  if (response.status === 409 && code === "IDEMPOTENCY_CONFLICT") {
    return {
      kind: "key-conflict",
      message: "Er ging iets mis bij het versturen. Probeer het opnieuw.",
    };
  }
  if (response.status === 422 && code === "FORM_CHECK_FAILED") {
    return {
      kind: "form-check",
      message:
        "We konden je formulier nog niet verwerken. Wacht enkele seconden en verstuur opnieuw.",
    };
  }
  if (response.status === 429 || code === "DAILY_LIMIT_REACHED") {
    return {
      kind: "rate-limited",
      message: message || "Te veel aanvragen. Probeer het later opnieuw of bel ons.",
    };
  }
  if (response.status === 400 || response.status === 409 || response.status === 422) {
    return { kind: "invalid", message: message || "Controleer de ingevulde gegevens.", fields: {} };
  }
  return { kind: "unavailable", message: unavailableMessage };
}

/** The total the customer saw, in cents; null when the indication has no total. */
export function expectedTotalCents(quote: BookingQuote | null): number | null {
  if (!quote || quote.total === null || quote.total === undefined) return null;
  if (quote.kind === "on-request" || quote.kind === "zone-missing" || quote.kind === "empty")
    return null;
  return Math.round(quote.total * 100);
}

/** POST /booking-requests body from a complete wizard draft. The API recalculates the price. */
export function bookingPayload(
  draft: BookingDraft,
  expectedTotal: number | null,
): Record<string, unknown> {
  if (!draft.location || !draft.vehicle || !draft.slotStart) throw new Error("Incomplete draft");
  const onSite = draft.location === "Op locatie";
  const notes = draft.customer.notes.trim();
  return {
    location: toLocationType(draft.location),
    ...(onSite
      ? {
          address: {
            postcode: draft.postcode.trim(),
            ...(draft.street.trim() ? { street: draft.street.trim() } : {}),
            ...(draft.city.trim() ? { city: draft.city.trim() } : {}),
          },
        }
      : {}),
    coveredGarage: onSite ? draft.garage : null,
    vehicle: {
      category: draft.vehicle,
      ...(draft.vehicleModel.trim() ? { makeModel: draft.vehicleModel.trim() } : {}),
    },
    services: draft.serviceIds,
    // F4.16: exactly the start time the API offered; the server checks and reserves it again.
    slot: { startAt: draft.slotStart },
    customer: {
      firstName: draft.customer.firstName.trim(),
      lastName: draft.customer.lastName.trim(),
      email: draft.customer.email.trim(),
      phone: draft.customer.phone.trim(),
    },
    ...(notes ? { notes } : {}),
    expectedTotalCents: expectedTotal,
  };
}

/** "Vanaf € 478,00" / "€ 397,00" / "Op aanvraag" for a server quote. */
export function serverTotalLabel(quote: ServerQuote, format: (euros: number) => string): string {
  if (quote.totalCents === null || quote.priceKind === "on_request") return "Op aanvraag";
  return `${quote.priceKind === "from" ? "Vanaf " : ""}${format(quote.totalCents / 100)}`;
}
