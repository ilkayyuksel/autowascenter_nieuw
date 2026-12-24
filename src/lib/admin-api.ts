/**
 * The one client for /api/v1/admin (F4.8). Pure TypeScript: no React, no Clerk import.
 *
 * - Every request carries a fresh Clerk session token as `Authorization: Bearer`; a 401 is retried
 *   once with a token fetched past Clerk's cache, and after that `onUnauthenticated` runs (the
 *   website then forgets its admin state and asks to sign in again).
 * - Errors become `AdminApiError` with the API's stable `code`, the field messages and the extra
 *   details of a 409 (current version, conflicting appointments, usage).
 * - Requests time out; nothing is cached (`no-store`). The browser never talks to the database
 *   and never holds a secret: the API checks the role and the permission on every request.
 */

export const ADMIN_API_PREFIX = "/api/v1/admin";
export const ADMIN_TIMEOUT_MS = 15_000;
/** F4.11: a 15 MB photo on a slow line, plus re-encoding on the server. */
export const ADMIN_UPLOAD_TIMEOUT_MS = 180_000;

export type AdminErrorKind =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation"
  | "rate_limited"
  | "unavailable";

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;
  /** Everything else the API sent in `error` (e.g. `currentVersion`, `appointments`, `usage`). */
  readonly details: Record<string, unknown>;
  constructor(
    status: number,
    code: string,
    message: string,
    fields: Record<string, string> = {},
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.details = details;
  }
  get kind(): AdminErrorKind {
    if (this.status === 401) return "unauthenticated";
    if (this.status === 403) return "forbidden";
    if (this.status === 404) return "not_found";
    if (this.status === 409) return "conflict";
    if (this.status === 400 || this.status === 422) return "validation";
    if (this.status === 429) return "rate_limited";
    return "unavailable";
  }
}

/** Dutch message for any failure; the API's own message wins when it sent one. */
export function adminErrorMessage(error: unknown): string {
  if (!(error instanceof AdminApiError)) return "Er ging iets mis. Probeer het opnieuw.";
  switch (error.code) {
    case "VERSION_CONFLICT":
      return "Deze gegevens werden intussen door iemand anders gewijzigd. De actuele versie is opnieuw geladen; controleer en probeer opnieuw.";
    case "NETWORK":
      return "De server is niet bereikbaar. Controleer je verbinding en probeer opnieuw. Je invoer blijft bewaard.";
    case "TIMEOUT":
      return "De server antwoordde niet op tijd. Probeer opnieuw. Je invoer blijft bewaard.";
    case "ABORTED":
      return "De upload is geannuleerd. Er is niets opgeslagen.";
  }
  if (error.kind === "forbidden") return "Je hebt geen toestemming voor deze actie.";
  if (error.kind === "unauthenticated") return "Je sessie is verlopen. Meld je opnieuw aan.";
  return error.message || "Er ging iets mis. Probeer het opnieuw.";
}

export interface AdminClientOptions {
  /** "" = same origin. */
  apiOrigin: string;
  /** Clerk session token; `fresh` skips Clerk's cache. null = not signed in. */
  getToken: (fresh: boolean) => Promise<string | null>;
  /** Called after a 401 that a fresh token did not solve. */
  onUnauthenticated?: () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** API prefix; the customer portal (F4.9) uses "/api/v1/me" with the same client. */
  prefix?: string;
  /** F4.11: XMLHttpRequest for uploads (upload progress); replaceable in tests. */
  xhrFactory?: () => XMLHttpRequest;
}

export interface UploadOptions {
  /** 0…1 while the bytes are sent. */
  onProgress?: (fraction: number) => void;
  /** Aborting cancels the transfer; the API then stores nothing. */
  signal?: AbortSignal;
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export function queryString(query: Query | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export type AdminClient = ReturnType<typeof createAdminClient>;

export function createAdminClient(options: AdminClientOptions) {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = options.timeoutMs ?? ADMIN_TIMEOUT_MS;
  const prefix = options.prefix ?? ADMIN_API_PREFIX;

  async function send(
    method: string,
    path: string,
    token: string | null,
    body: unknown,
    query: Query | undefined,
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(`${options.apiOrigin}${prefix}${path}${queryString(query)}`, {
        method,
        headers: {
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
      });
    } catch {
      throw controller.signal.aborted
        ? new AdminApiError(0, "TIMEOUT", "Time-out")
        : new AdminApiError(0, "NETWORK", "Netwerkfout");
    } finally {
      clearTimeout(timer);
    }
  }

  async function request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    init: { body?: unknown; query?: Query } = {},
  ): Promise<T> {
    let response = await send(method, path, await options.getToken(false), init.body, init.query);
    if (response.status === 401) {
      // A cached Clerk token may just have expired: one more try with a fresh one.
      const fresh = await options.getToken(true);
      if (fresh) response = await send(method, path, fresh, init.body, init.query);
    }
    if (response.status === 204) return undefined as T;
    let json: Envelope | null = null;
    try {
      json = (await response.json()) as Envelope | null;
    } catch {
      json = null;
    }
    return settle<T>(response.status, json);
  }

  type Envelope = { data?: unknown; error?: Record<string, unknown>; page?: unknown };

  /** The value of a successful answer, or the API error as AdminApiError. */
  function settle<T>(status: number, json: Envelope | null): T {
    const response = { ok: status >= 200 && status < 300, status };
    if (response.ok && json && "data" in json) {
      // Lists come with `page`; everything else is the bare `data`.
      return (json.page !== undefined ? { data: json.data, page: json.page } : json.data) as T;
    }
    if (response.status === 401) options.onUnauthenticated?.();
    const error = json?.error ?? {};
    const { code, message, fields, ...details } = error as {
      code?: unknown;
      message?: unknown;
      fields?: unknown;
    };
    throw new AdminApiError(
      response.status,
      typeof code === "string" ? code : `HTTP_${response.status}`,
      typeof message === "string" ? message : "",
      fields && typeof fields === "object" ? (fields as Record<string, string>) : {},
      details,
    );
  }

  /** F4.11: one file as multipart/form-data (field `file`), with progress and cancel. */
  function sendFile(path: string, token: string | null, file: Blob, upload: UploadOptions) {
    return new Promise<{ status: number; json: Envelope | null }>((resolve, reject) => {
      if (upload.signal?.aborted) {
        reject(new AdminApiError(0, "ABORTED", "Geannuleerd"));
        return;
      }
      const xhr = (options.xhrFactory ?? (() => new XMLHttpRequest()))();
      xhr.open("POST", `${options.apiOrigin}${prefix}${path}`);
      xhr.timeout = ADMIN_UPLOAD_TIMEOUT_MS;
      xhr.withCredentials = false;
      xhr.setRequestHeader("accept", "application/json");
      if (token) xhr.setRequestHeader("authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0)
          upload.onProgress?.(event.loaded / event.total);
      };
      xhr.onload = () => {
        let json: Envelope | null = null;
        try {
          json = xhr.responseText ? (JSON.parse(xhr.responseText) as Envelope) : null;
        } catch {
          json = null;
        }
        resolve({ status: xhr.status, json });
      };
      xhr.onerror = () => reject(new AdminApiError(0, "NETWORK", "Netwerkfout"));
      xhr.ontimeout = () => reject(new AdminApiError(0, "TIMEOUT", "Time-out"));
      xhr.onabort = () => reject(new AdminApiError(0, "ABORTED", "Geannuleerd"));
      upload.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
      const form = new FormData();
      // The server ignores the name; a neutral one keeps the owner's file names off the wire.
      form.append("file", file, "foto");
      xhr.send(form);
    });
  }

  async function uploadFile<T>(path: string, file: Blob, upload: UploadOptions = {}): Promise<T> {
    let result = await sendFile(path, await options.getToken(false), file, upload);
    if (result.status === 401) {
      const fresh = await options.getToken(true);
      if (fresh) result = await sendFile(path, fresh, file, upload);
    }
    return settle<T>(result.status, result.json);
  }

  /** F4.11: a protected file (admin photo preview) as a Blob. */
  async function blob(path: string): Promise<Blob> {
    let response = await send("GET", path, await options.getToken(false), undefined, undefined);
    if (response.status === 401) {
      const fresh = await options.getToken(true);
      if (fresh) response = await send("GET", path, fresh, undefined, undefined);
    }
    if (response.ok) return response.blob();
    let json: Envelope | null = null;
    try {
      json = (await response.json()) as Envelope | null;
    } catch {
      json = null;
    }
    return settle<Blob>(response.status, json);
  }

  return {
    upload: uploadFile,
    blob,
    get: <T>(path: string, query?: Query) => request<T>("GET", path, query ? { query } : {}),
    post: <T>(path: string, body: unknown) => request<T>("POST", path, { body }),
    put: <T>(path: string, body: unknown) => request<T>("PUT", path, { body }),
    patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, { body }),
    delete: (path: string, query?: Query) => request<void>("DELETE", path, query ? { query } : {}),
  };
}

// ---- Money, minutes and times ------------------------------------------------------------------

/** "149", "149,5", "149,50", "1.049,00", "€ 79" → whole cents; null for anything else. */
export function parseEuroInput(input: string): number | null {
  const cleaned = input.replace(/[€\s\u00a0]/g, "");
  if (!cleaned) return null;
  // Dots as thousands separators only when a comma is the decimal separator or groups are of 3.
  const normalised = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(cleaned)
      ? cleaned.replace(/\./g, "")
      : cleaned;
  if (!/^\d+(\.\d{1,2})?$/.test(normalised)) return null;
  const [whole, fraction = ""] = normalised.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 10_000_000 ? cents : null;
}

/** Cents → an input value in Belgian notation without the euro sign: 14950 → "149,50". */
export const centsToInput = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? ""
    : cents % 100 === 0
      ? String(cents / 100)
      : (cents / 100).toFixed(2).replace(".", ",");

/** Cents → "€ 149" / "€ 149,50". */
export const formatCents = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? "—"
    : new Intl.NumberFormat("nl-BE", {
        style: "currency",
        currency: "EUR",
        minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
      }).format(cents / 100);

/** Whole minutes 1..1440, or null for an empty or invalid entry (never a default). */
export function parseMinutesInput(input: string): number | null {
  const value = input.trim();
  if (!/^\d{1,4}$/.test(value)) return null;
  const minutes = Number(value);
  return minutes >= 1 && minutes <= 1440 ? minutes : null;
}

export const formatMinutes = (minutes: number | null | undefined) => {
  if (minutes === null || minutes === undefined) return "Niet ingesteld";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} u${m ? ` ${m} min` : ""}` : `${m} min`;
};

function zoneOffsetMinutes(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - instant) / 60_000);
}

/**
 * A wall-clock date and time in the business time zone as ISO 8601 with its offset, e.g.
 * ("2027-03-15", "09:00", "Europe/Brussels") → "2027-03-15T09:00:00+01:00".
 */
export function zonedIso(date: string, time: string, timeZone: string): string {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  let offset = zoneOffsetMinutes(wall, timeZone);
  offset = zoneOffsetMinutes(wall - offset * 60_000, timeZone);
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${date}T${time}:00${sign}${hh}:${mm}`;
}

/** Calendar date (YYYY-MM-DD) and time (HH:MM) of an instant in the business time zone. */
export function zonedParts(value: string | Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

export const formatDateTime = (value: string | null | undefined, timeZone = "Europe/Brussels") =>
  value
    ? new Intl.DateTimeFormat("nl-BE", {
        timeZone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "—";

export const formatDay = (date: string | null | undefined) =>
  date
    ? new Intl.DateTimeFormat("nl-BE", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${date}T00:00:00Z`))
    : "—";

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Monday of the week of `date`. */
export function weekStart(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  return addDays(date, 1 - day);
}

// ---- Labels ------------------------------------------------------------------------------------

export const bookingStatuses = [
  "requested",
  "under_review",
  "accepted",
  "confirmed",
  "completed",
  "cancelled",
] as const;
export type BookingStatus = (typeof bookingStatuses)[number];

export const bookingStatusLabel: Record<string, string> = {
  requested: "Aangevraagd",
  under_review: "In behandeling",
  accepted: "Aanvaard",
  confirmed: "Ingepland (bevestigd)",
  completed: "Afgewerkt",
  cancelled: "Geannuleerd",
};
export const locationLabel: Record<string, string> = {
  detailcenter: "Detailcenter",
  on_site: "Op locatie",
};
export const periodLabel: Record<string, string> = {
  morning: "Voormiddag",
  afternoon: "Namiddag",
  no_preference: "Geen voorkeur",
};
export const priceKindLabel: Record<string, string> = {
  exact: "Exact",
  from: "Vanaf",
  on_request: "Op aanvraag",
};
export const durationSourceLabel: Record<string, string> = {
  vehicle_location: "Voertuig + locatie",
  vehicle: "Per voertuig",
  location: "Per locatie",
  service_default: "Algemeen voor de dienst",
};
export const enquiryTypeLabel: Record<string, string> = {
  contact: "Contact",
  business_quote: "Bedrijfsofferte",
  gift_card: "Cadeaubon",
};
export const enquiryStatusLabel: Record<string, string> = {
  new: "Nieuw",
  in_progress: "In behandeling",
  answered: "Beantwoord",
  archived: "Gearchiveerd",
};
export const weekdayLabel = [
  "",
  "Maandag",
  "Dinsdag",
  "Woensdag",
  "Donderdag",
  "Vrijdag",
  "Zaterdag",
  "Zondag",
];

/** Which lifecycle actions the API accepts from a status (mirror of the domain transitions). */
export function bookingActions(status: string) {
  return {
    review: status === "requested",
    accept: status === "requested" || status === "under_review",
    finalPrice: ["requested", "under_review", "accepted"].includes(status),
    agreement: ["requested", "under_review", "accepted"].includes(status),
    schedule: status === "accepted",
    reschedule: status === "confirmed",
    release: status === "confirmed",
    complete: status === "confirmed",
    cancel: ["requested", "under_review", "accepted", "confirmed"].includes(status),
  };
}

// ---- Response types (what the API sends inside `data`) -----------------------------------------

export interface PageInfo {
  page: number;
  pageSize: number;
  total: number;
}
export interface Paged<T> {
  data: T[];
  page: PageInfo;
}

export interface BookingSummary {
  id: string;
  reference: string;
  status: BookingStatus;
  location: "detailcenter" | "on_site";
  contactFirstName: string;
  contactLastName: string;
  vehicleCategoryName: string;
  travelZoneName: string | null;
  preferredDate: string;
  alternativeDate: string | null;
  preferredPeriod: string;
  priceKind: string;
  totalCents: number | null;
  finalPriceCents: number | null;
  customerAgreed: boolean;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  linkedCustomer: boolean;
  services: string[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface BookingDetail extends Omit<BookingSummary, "services" | "customerAgreed"> {
  customerId: string | null;
  contactEmail: string;
  contactPhone: string;
  postcode: string | null;
  street: string | null;
  city: string | null;
  coveredGarage: boolean | null;
  vehicleMakeModel: string | null;
  notes: string | null;
  servicesSubtotalCents: number;
  travelFeeCents: number;
  onSiteMinimumCents: number | null;
  finalPriceSetAt: string | null;
  customerAgreedAt: string | null;
  customerAgreedPriceCents: number | null;
  totalDurationMinutes: number | null;
  adminNotes: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  source: string;
  items: {
    serviceSlug: string;
    serviceName: string;
    role: "main" | "extra";
    priceKind: string;
    amountCents: number | null;
    snapshotDurationMinutes: number | null;
    currentDuration: { status: string; minutes: number | null; source: string | null };
  }[];
  currentTotalDurationMinutes: number | null;
  durationsMissing: string[];
  history: {
    fromStatus: string | null;
    toStatus: string;
    actor: string;
    staffMember: { id: string; displayName: string | null } | null;
    note: string | null;
    createdAt: string;
  }[];
}

export interface HoursDay {
  weekday: number;
  status: "open" | "closed" | "not_configured";
  opensAt: string | null;
  closesAt: string | null;
}
export interface HoursWeek {
  days: HoursDay[];
  revision: string;
}

export interface BlockedPeriod {
  id: string;
  startsOn: string;
  endsOn: string;
  startTime: string | null;
  endTime: string | null;
  wholeDays: boolean;
  reason: string;
  version: number;
}

export interface ScheduleView {
  timezone: string;
  from: string;
  to: string;
  detailingWorkHours: HoursDay[];
  /** F4.17: the owner's travel buffer (null = not configured, 0 = none). */
  travelBufferMinutes?: number | null;
  /**
   * F4.17: consecutive active appointments at different places in this period that lie closer
   * together than the buffer (planned before it was set). Detected only, never moved.
   */
  travelConflicts?: {
    earlierReference: string;
    laterReference: string;
    gapMinutes: number;
    missingMinutes: number;
  }[];
  appointments: {
    id: string;
    reference: string;
    status: string;
    location: string;
    contactFirstName: string;
    contactLastName: string;
    vehicleCategoryName: string;
    travelZoneName: string | null;
    scheduledStartAt: string;
    scheduledEndAt: string;
    totalDurationMinutes: number | null;
    /** F4.16: names of the selected treatments (snapshot). */
    services?: string[];
    version: number;
    /** "reservation": an active request holding the start time the customer chose (F4.16). */
    kind: "appointment" | "reservation" | "cancelled_appointment";
    blocksCapacity: boolean;
  }[];
  requests: {
    id: string;
    reference: string;
    status: string;
    location: string;
    contactFirstName: string;
    contactLastName: string;
    preferredDate: string;
    alternativeDate: string | null;
    preferredPeriod: string;
    version: number;
  }[];
  blockedPeriods: BlockedPeriod[];
}

export interface ServiceCategoryRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  active: boolean;
  serviceCount: number;
  version: number;
}
export interface VehicleCategoryRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  examples: string;
  sortOrder: number;
  active: boolean;
  offerCount: number;
  version: number;
}
export interface ServiceRow {
  id: string;
  slug: string;
  categoryId: string;
  category: string;
  name: string;
  description: string;
  role: "main" | "extra";
  exclusiveGroup: string | null;
  requiresCoveredGarageOnSite: boolean;
  bookable: boolean;
  visible: boolean;
  active: boolean;
  sortOrder: number;
  imagePath: string | null;
  usedInBookingRequests: boolean;
  version: number;
}
export interface PriceRow {
  id: string;
  service: string;
  serviceName: string;
  serviceActive: boolean;
  vehicle: string;
  vehicleName: string;
  vehicleActive: boolean;
  location: "detailcenter" | "on_site";
  available: boolean;
  priceKind: "exact" | "from" | "on_request";
  amountCents: number | null;
  updatedAt: string;
  version: number;
}
export interface PriceMatrix {
  vatIncluded: true;
  prices: PriceRow[];
}
export interface PriceChange {
  service: string;
  vehicle: string;
  location: "detailcenter" | "on_site";
  available: boolean;
  priceKind: "exact" | "from" | "on_request";
  amountCents: number | null;
  expectedVersion: number | null;
}

export interface DurationSetting {
  id: string;
  service: string;
  vehicle: string | null;
  location: "detailcenter" | "on_site" | null;
  durationMinutes: number;
  version: number;
}
export interface DurationEffective {
  service: string;
  serviceActive: boolean;
  vehicle: string;
  location: "detailcenter" | "on_site";
  offered: boolean;
  status: "configured" | "not_configured";
  minutes: number | null;
  source: string | null;
}
export interface DurationOverview {
  precedence: string[];
  settings: DurationSetting[];
  effective: DurationEffective[];
  notConfiguredCount: number;
}
export interface DurationChange {
  service: string;
  vehicle: string | null;
  location: "detailcenter" | "on_site" | null;
  durationMinutes: number | null;
  expectedVersion: number | null;
}

export interface PostcodeRule {
  id: string;
  zoneId: string;
  postcodeFrom: number;
  postcodeTo: number;
  priority: number;
  note: string;
  active: boolean;
  version: number;
}
export interface TravelZoneRow {
  id: string;
  slug: string;
  name: string;
  feeCents: number;
  sortOrder: number;
  active: boolean;
  version: number;
  rules: PostcodeRule[];
}
export interface ZoneLookup {
  postcode: string;
  zone: { slug: string; name: string; feeCents: number } | null;
  matchingActiveRules: number;
  inServiceArea: boolean;
}

export interface BusinessSettings {
  onSiteMinimumCents: number;
  maxPreferenceDaysAhead: number;
  /** F4.16: minutes between bookable start times; null = not configured (no online slots). */
  slotIntervalMinutes: number | null;
  /**
   * F4.17: travel buffer between consecutive appointments at different places; null = not
   * configured (no on-site start times online), 0 = explicitly none.
   */
  travelBufferMinutes: number | null;
  phone: string;
  whatsapp: string;
  email: string;
  street: string;
  postcode: string;
  city: string;
  vatNumber: string;
  timezone: string;
  version: number;
}

export interface CustomerSummary {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  hasAccount: boolean;
  anonymized: boolean;
  bookingRequestCount: number;
  createdAt: string;
}
export interface CustomerDetail {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
  phone: string | null;
  hasAccount: boolean;
  emailVerified: boolean;
  createdAt: string;
  vehicles: {
    id: string;
    vehicleCategory: string;
    makeModel: string | null;
    label: string | null;
    active: boolean;
  }[];
  bookingRequests: {
    id: string;
    reference: string;
    status: string;
    location: string;
    preferredDate: string;
    scheduledStartAt: string | null;
    createdAt: string;
  }[];
}

export interface EnquirySummary {
  id: string;
  reference: string;
  type: "contact" | "business_quote" | "gift_card";
  status: "new" | "in_progress" | "answered" | "archived";
  name: string;
  subject: string | null;
  handledBy: string | null;
  answeredAt: string | null;
  createdAt: string;
  version: number;
}
export interface EnquiryDetail extends Omit<EnquirySummary, "handledBy"> {
  email: string;
  phone: string | null;
  message: string | null;
  details: Record<string, unknown> | null;
  handledBy: { id: string; displayName: string } | null;
}

export interface StaffRow {
  id: string;
  clerkUserId: string;
  displayName: string;
  role: "owner" | "staff";
  active: boolean;
  createdAt: string;
  version: number;
}

export interface AuditRow {
  id: number | string;
  createdAt: string;
  entity: string;
  entityId: string;
  action: string;
  staffMember: { id: string | null; displayName: string | null };
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string | null;
}

export interface PromotionRow {
  id: string;
  name: string;
  discountPercent: number;
  startsOn: string;
  endsOn: string;
  active: boolean;
  referencePriceCents: number;
  services: string[];
  appliedToPrices: false;
  version: number;
}

/** F4.11: an uploaded photo as the admin API shows it (no storage key, no path). */
export interface GalleryAsset {
  id: string;
  status: "active" | "archived";
  sourceFormat: "jpeg" | "png" | "webp";
  sourceBytes: number;
  mimeType: string;
  width: number;
  height: number;
  createdAt: string;
  variants: {
    variant: "thumb" | "standard" | "large";
    width: number;
    height: number;
    bytes: number;
  }[];
  previewPath: string;
}

export interface GalleryRow {
  id: string;
  title: string;
  description: string | null;
  category: "carwash" | "detailing";
  kind: "atmosphere" | "result";
  /** A built-in image of the website build, or null when `imageAssetId` is set. */
  imagePath: string | null;
  imageAssetId: string | null;
  asset: GalleryAsset | null;
  afterImagePath: string | null;
  alt: string;
  resultConsent: boolean;
  published: boolean;
  sortOrder: number;
  version: number;
}

/** Field names that may appear in an audit summary; values of personal data are never shown. */
const personalFields = new Set([
  "contactEmail",
  "contactPhone",
  "contactFirstName",
  "contactLastName",
  "email",
  "phone",
  "firstName",
  "lastName",
  "street",
  "notes",
  "message",
  "adminNotes",
  "clerkUserId",
]);

/** "amountCents: 7900 → 8400; version: 3 → 4" without personal data. */
export function auditSummary(row: Pick<AuditRow, "before" | "after">): string {
  const before = row.before ?? {};
  const after = row.after ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) => k !== "version",
  );
  if (!keys.length) return "—";
  const show = (key: string, value: unknown) => {
    if (personalFields.has(key)) return "(verborgen)";
    if (value === undefined) return "—";
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.length > 60 ? `${text.slice(0, 57)}…` : text;
  };
  return keys
    .slice(0, 6)
    .map((k) =>
      k in before && k in after
        ? `${k}: ${show(k, before[k])} → ${show(k, after[k])}`
        : `${k}: ${show(k, k in after ? after[k] : before[k])}`,
    )
    .join("; ");
}
