/**
 * F4.16: real start times from GET /api/v1/availability. The website never calculates or invents
 * availability: it shows exactly what the API answered, and nothing when the API is unreachable.
 */
import { toLocationType, type BookingLocation } from "./booking";

export type PlanningStatus =
  | "available"
  | "duration_not_configured"
  | "slot_interval_not_configured"
  | "work_hours_not_configured";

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

/** Query string for one selection and range; also the cache key of that answer. */
export function availabilityQuery(selection: AvailabilitySelection, from: string, to: string) {
  const params = new URLSearchParams({
    services: [...selection.services].sort().join(","),
    vehicle: selection.vehicle,
    location: toLocationType(selection.location),
    from,
    to,
  });
  if (selection.location === "Op locatie") {
    params.set("postcode", selection.postcode);
    if (selection.garage !== null) params.set("coveredGarage", String(selection.garage));
  }
  return params.toString();
}

const isAvailability = (value: unknown): value is Availability =>
  !!value &&
  typeof value === "object" &&
  typeof (value as Availability).status === "string" &&
  Array.isArray((value as Availability).dates);

/** Never throws; anything but a valid 200 answer means "no start times can be shown". */
export async function fetchAvailability(
  apiOrigin: string,
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AvailabilityResult> {
  let response: Response;
  try {
    response = await fetchImpl(`${apiOrigin}/api/v1/availability?${query}`, {
      headers: { accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
    });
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
