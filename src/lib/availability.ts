/**
 * F4.16: real start times from the availability API. The website never calculates or invents
 * availability: it shows exactly what the API answered, and nothing when the API is unreachable.
 * F4.17: asked with POST /api/v1/availability so that the on-site service address travels in the
 * body (never in a URL); a signed-in visitor sends their session token, so that their own
 * appointments at the same address need no travel buffer. The buffer itself is the server's.
 */
import { toLocationType, type BookingLocation } from "./booking";

export type PlanningStatus =
  | "available"
  | "duration_not_configured"
  | "slot_interval_not_configured"
  | "work_hours_not_configured"
  | "travel_buffer_not_configured";

export interface AvailableSlot {
  /** ISO 8601 UTC start moment, sent back unchanged when booking. */
  startAt: string;
  /** Local start time "HH:MM" in Europe/Brussels. */
  time: string;
}

export interface Availability {
  status: PlanningStatus;
  message: string | null;
  timezone: string;
  durationMinutes: number | null;
  slotIntervalMinutes: number | null;
  missingServices: string[];
  from: string;
  to: string;
  latestDate: string;
  dates: { date: string; slots: AvailableSlot[] }[];
}

export interface AvailabilitySelection {
  services: string[];
  vehicle: string;
  location: BookingLocation;
  postcode: string;
  /** F4.17: on-site street with house number and city, as typed in step 1 (may be empty). */
  street?: string;
  city?: string;
  garage: boolean | null;
}

export type AvailabilityResult =
  | { kind: "ok"; data: Availability }
  | { kind: "invalid"; message: string }
  | { kind: "unavailable"; message: string };

export const availabilityUnavailableMessage =
  "De beschikbare tijdstippen konden niet geladen worden. Je ingevulde gegevens blijven bewaard. Probeer het opnieuw of bel ons.";

/** Days the wizard asks for at once (the API allows at most 62). */
export const AVAILABILITY_WINDOW_DAYS = 28;

/** JSON body of POST /api/v1/availability for one selection and range. */
export function availabilityRequest(selection: AvailabilitySelection, from: string, to: string) {
  const onSite = selection.location === "Op locatie";
  const street = selection.street?.trim() ?? "";
  const city = selection.city?.trim() ?? "";
  return {
    services: [...selection.services].sort(),
    vehicle: selection.vehicle,
    location: toLocationType(selection.location),
    ...(onSite
      ? {
          postcode: selection.postcode,
          ...(street || city
            ? { address: { ...(street ? { street } : {}), ...(city ? { city } : {}) } }
            : {}),
        }
      : {}),
    coveredGarage: onSite ? selection.garage : null,
    from,
    to,
  };
}
export type AvailabilityRequest = ReturnType<typeof availabilityRequest>;

const isAvailability = (value: unknown): value is Availability =>
  !!value &&
  typeof value === "object" &&
  typeof (value as Availability).status === "string" &&
  Array.isArray((value as Availability).dates);

/**
 * Never throws; anything but a valid 200 answer means "no start times can be shown". A rejected
 * session (401) is asked again as a guest: the answer is then only more careful, never wrong.
 */
export async function fetchAvailability(
  apiOrigin: string,
  body: AvailabilityRequest,
  options: { sessionToken?: string | null; fetchImpl?: typeof fetch } = {},
): Promise<AvailabilityResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const send = (token: string | null) =>
    fetchImpl(`${apiOrigin}/api/v1/availability`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
    });
  let response: Response;
  try {
    response = await send(options.sessionToken ?? null);
    if (response.status === 401 && options.sessionToken) response = await send(null);
  } catch {
    return { kind: "unavailable", message: availabilityUnavailableMessage };
  }
  let json: { data?: unknown; error?: { message?: unknown } } = {};
  try {
    json = (await response.json()) as typeof json;
  } catch {
    /* handled below */
  }
  if (response.ok && isAvailability(json.data)) return { kind: "ok", data: json.data };
  if (response.status === 400 || response.status === 422) {
    const message = typeof json.error?.message === "string" ? json.error.message : "";
    return { kind: "invalid", message: message || "Controleer je keuze in de vorige stappen." };
  }
  return { kind: "unavailable", message: availabilityUnavailableMessage };
}

/** Whether a start time is among the offered slots of an answer. */
export const offersSlot = (data: Availability | null | undefined, startAt: string) =>
  !!data && data.dates.some((d) => d.slots.some((s) => s.startAt === startAt));

const timeFormat = new Intl.DateTimeFormat("nl-BE", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Brussels",
});
const dayFormat = new Intl.DateTimeFormat("nl-BE", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Brussels",
});

/** "09:00" for an ISO moment, in Brussels time. */
export const slotTime = (iso: string) => timeFormat.format(new Date(iso));

/** "dinsdag 3 maart 2026, 09:00–10:30" (end only when the duration is known). */
export function slotLabel(startAt: string, durationMinutes: number | null) {
  const start = new Date(startAt);
  const end =
    durationMinutes === null
      ? ""
      : `–${timeFormat.format(new Date(start.getTime() + durationMinutes * 60_000))}`;
  return `${dayFormat.format(start)}, ${timeFormat.format(start)}${end}`;
}
