/**
 * Public site data from the REST API (F4.7): the live catalogue, prices, travel zones, postcode
 * rules, public business details and opening hours. PostgreSQL is the source; the website never
 * falls back to a copy of prices or zones in its own code.
 *
 * - One client for the three public resources, with a time-out, typed errors and validation of
 *   every response (zod). No secret is involved: these endpoints are public and need no login.
 * - `createPublicDataLoader` adds a short in-process cache for the web server (SSR and server
 *   functions), so a page view does not query the API three times per visitor. Failures are never
 *   cached: the next request tries again.
 * - `toDomainCatalog` turns the API response into the `Catalog` shape of packages/domain, so the
 *   wizard computes indications with the same functions and the same data as the backend.
 *
 * Relative imports only: the backend tests import this file to prove both sides agree.
 */
import { z } from "zod";
import type { Catalog } from "../../packages/domain/src/index.ts";

export const publicApiPaths = {
  catalog: "/api/v1/catalog",
  business: "/api/v1/business",
  openingHours: "/api/v1/opening-hours",
} as const;
export type PublicResource = keyof typeof publicApiPaths;

// ---- Response schemas (what GET /api/v1/… returns inside `data`) -------------------------------

const slug = z.string().min(1).max(80);
const label = z.string().max(2000);
const cents = z.number().int().min(0);
const time = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .nullable();

export const catalogResponseSchema = z.object({
  catalogVersion: z.string(),
  /** Content hash of the catalogue; changes with every visible change. */
  revision: z.string().min(1).max(64),
  vatIncluded: z.literal(true),
  vehicleCategories: z.array(z.object({ slug, name: label, description: label, examples: label })),
  serviceCategories: z.array(z.object({ slug, name: label, description: label })),
  services: z.array(
    z.object({
      slug,
      name: label,
      description: label,
      category: slug,
      role: z.enum(["main", "extra"]),
      exclusiveGroup: slug.nullable(),
      requiresCoveredGarageOnSite: z.boolean(),
      bookable: z.boolean(),
    }),
  ),
  prices: z.array(
    z.object({
      service: slug,
      vehicle: slug,
      location: z.enum(["detailcenter", "on_site"]),
      available: z.boolean(),
      priceKind: z.enum(["exact", "from", "on_request"]),
      amountCents: cents.nullable(),
    }),
  ),
  travelZones: z.array(z.object({ slug, name: label, feeCents: cents })),
  zoneRules: z.array(
    z.object({
      zone: slug,
      postcodeFrom: z.number().int().min(1000).max(9999),
      postcodeTo: z.number().int().min(1000).max(9999),
      priority: z.number().int().min(0),
    }),
  ),
  onSiteMinimumCents: cents,
  maxPreferenceDaysAhead: z.number().int().positive(),
  timezone: z.string(),
});
export type PublicCatalog = z.infer<typeof catalogResponseSchema>;

export const businessResponseSchema = z.object({
  phone: z.string().min(1).max(30),
  whatsapp: z.string().min(1).max(30),
  email: z.string().min(3).max(254),
  address: z.object({
    street: z.string().min(1).max(120),
    postcode: z.string().min(1).max(10),
    city: z.string().min(1).max(80),
  }),
  vatNumber: z.string().max(20),
  timezone: z.string(),
});
export type PublicBusiness = z.infer<typeof businessResponseSchema>;

const day = z.object({
  weekday: z.number().int().min(1).max(7),
  closed: z.boolean(),
  opensAt: time,
  closesAt: time,
});
export const openingHoursResponseSchema = z.object({
  timezone: z.string(),
  weekly: z.array(day),
  /** Detailing work hours: used for request validation, never shown as availability. */
  detailingWorkHours: z.array(day),
  closedDays: z.array(z.object({ startsOn: z.string(), endsOn: z.string() })),
});
export type PublicOpeningHours = z.infer<typeof openingHoursResponseSchema>;

const schemas = {
  catalog: catalogResponseSchema,
  business: businessResponseSchema,
  openingHours: openingHoursResponseSchema,
} as const;
export interface PublicResourceData {
  catalog: PublicCatalog;
  business: PublicBusiness;
  openingHours: PublicOpeningHours;
}

// ---- Fetching ----------------------------------------------------------------------------------

/** Why a resource is unavailable; shown to nobody, only used for logs and tests. */
export type FailureReason = "not_configured" | "timeout" | "network" | "http" | "invalid";

export class PublicApiError extends Error {
  readonly reason: FailureReason;
  readonly status: number | null;
  constructor(reason: FailureReason, message: string, status: number | null = null) {
    super(message);
    this.name = "PublicApiError";
    this.reason = reason;
    this.status = status;
  }
}

export const DEFAULT_TIMEOUT_MS = 3000;

/** One public GET with a time-out; resolves to the validated `data`, or throws PublicApiError. */
export async function fetchPublicResource<K extends PublicResource>(
  origin: string,
  resource: K,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<PublicResourceData[K]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(`${origin}${publicApiPaths[resource]}`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
  } catch {
    throw controller.signal.aborted
      ? new PublicApiError("timeout", `${resource}: no answer in time`)
      : new PublicApiError("network", `${resource}: API not reachable`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw new PublicApiError("http", `${resource}: HTTP ${response.status}`, response.status);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new PublicApiError("invalid", `${resource}: no JSON`);
  }
  const parsed = schemas[resource].safeParse((body as { data?: unknown } | null)?.data);
  if (!parsed.success) throw new PublicApiError("invalid", `${resource}: unexpected shape`);
  return parsed.data as PublicResourceData[K];
}

export type Resource<T> =
  { status: "ok"; data: T } | { status: "unavailable"; reason: FailureReason };

/** What the root route loader hands to every page. Each part can fail on its own. */
export interface PublicSiteData {
  catalog: Resource<PublicCatalog>;
  business: Resource<PublicBusiness>;
  openingHours: Resource<PublicOpeningHours>;
}

export function unavailableSiteData(reason: FailureReason): PublicSiteData {
  return {
    catalog: { status: "unavailable", reason },
    business: { status: "unavailable", reason },
    openingHours: { status: "unavailable", reason },
  };
}

/**
 * Cache time per resource on the web server. Prices are kept only briefly; a refresh after an
 * admin change shows the new data within this window. Failures are never cached.
 */
export const cacheTtlMs: Record<PublicResource, number> = {
  catalog: 10_000,
  business: 60_000,
  openingHours: 60_000,
};

export interface PublicDataLoaderOptions {
  /** API origin as seen from where this runs; null = not configured (nothing is fetched). */
  origin: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  ttlMs?: Partial<Record<PublicResource, number>>;
  now?: () => number;
  onError?: (resource: PublicResource, error: PublicApiError) => void;
}

/** Loads the three resources in parallel, with a short cache and one request in flight per resource. */
export function createPublicDataLoader(options: PublicDataLoaderOptions) {
  const now = options.now ?? Date.now;
  const cache = new Map<PublicResource, { expires: number; data: unknown }>();
  const inFlight = new Map<PublicResource, Promise<Resource<unknown>>>();

  async function load<K extends PublicResource>(
    resource: K,
  ): Promise<Resource<PublicResourceData[K]>> {
    if (!options.origin) return { status: "unavailable", reason: "not_configured" };
    const hit = cache.get(resource);
    if (hit && hit.expires > now()) {
      return { status: "ok", data: hit.data as PublicResourceData[K] };
    }
    const running = inFlight.get(resource);
    if (running) return running as Promise<Resource<PublicResourceData[K]>>;
    const origin = options.origin;
    const request = (async (): Promise<Resource<PublicResourceData[K]>> => {
      try {
        const data = await fetchPublicResource(origin, resource, {
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        });
        cache.set(resource, {
          expires: now() + (options.ttlMs?.[resource] ?? cacheTtlMs[resource]),
          data,
        });
        return { status: "ok", data };
      } catch (error) {
        const failure =
          error instanceof PublicApiError
            ? error
            : new PublicApiError("network", `${resource}: unexpected failure`);
        options.onError?.(resource, failure);
        return { status: "unavailable", reason: failure.reason };
      } finally {
        inFlight.delete(resource);
      }
    })();
    inFlight.set(resource, request);
    return request;
  }

  return async function loadPublicSiteData(): Promise<PublicSiteData> {
    const [catalog, business, openingHours] = await Promise.all([
      load("catalog"),
      load("business"),
      load("openingHours"),
    ]);
    return { catalog, business, openingHours };
  };
}

// ---- Catalogue in the shape of packages/domain --------------------------------------------------

/**
 * The domain catalogue of the API response. `bookableOnly` (default) gives exactly what the
 * backend prices against (`loadCatalog`: active, bookable services, active vehicles, zones and
 * rules); without it, visible services that cannot be requested are included for display.
 */
export function toDomainCatalog(
  data: PublicCatalog,
  options: { bookableOnly?: boolean } = {},
): Catalog {
  const bookableOnly = options.bookableOnly ?? true;
  const services = data.services.filter((s) => !bookableOnly || s.bookable);
  const included = new Set(services.map((s) => s.slug));
  return {
    vehicles: data.vehicleCategories.map((v, i) => ({ ...v, sortOrder: i + 1 })),
    serviceCategories: data.serviceCategories.map((c, i) => ({ ...c, sortOrder: i + 1 })),
    services: services.map((s, i) => ({
      slug: s.slug,
      name: s.name,
      categorySlug: s.category,
      role: s.role,
      exclusiveGroup: s.exclusiveGroup,
      requiresCoveredGarageOnSite: s.requiresCoveredGarageOnSite,
      description: s.description,
      sortOrder: i + 1,
    })),
    offers: data.prices.filter((p) => included.has(p.service)),
    zones: data.travelZones.map((z, i) => ({ ...z, sortOrder: i + 1 })),
    zoneRules: data.zoneRules.map((r) => ({ ...r, note: "" })),
    onSiteMinimumCents: data.onSiteMinimumCents,
  };
}

/**
 * An API-shaped catalogue built from a domain catalogue: only for clearly marked demo screens
 * (src/lib/demo-catalog.ts) and tests. Public pages always use the response of the live API.
 */
export function catalogFromDomain(catalog: Catalog, revision = "demo"): PublicCatalog {
  const bySort = <T extends { sortOrder: number }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
  return {
    catalogVersion: new Date(0).toISOString(),
    revision,
    vatIncluded: true,
    vehicleCategories: bySort(catalog.vehicles).map(({ slug, name, description, examples }) => ({
      slug,
      name,
      description,
      examples,
    })),
    serviceCategories: bySort(catalog.serviceCategories).map(({ slug, name, description }) => ({
      slug,
      name,
      description,
    })),
    services: bySort(catalog.services).map((s) => ({
      slug: s.slug,
      name: s.name,
      description: s.description,
      category: s.categorySlug,
      role: s.role,
      exclusiveGroup: s.exclusiveGroup,
      requiresCoveredGarageOnSite: s.requiresCoveredGarageOnSite,
      bookable: true,
    })),
    prices: catalog.offers.map((o) => ({ ...o })),
    travelZones: bySort(catalog.zones).map(({ slug, name, feeCents }) => ({
      slug,
      name,
      feeCents,
    })),
    zoneRules: catalog.zoneRules.map(({ zone, postcodeFrom, postcodeTo, priority }) => ({
      zone,
      postcodeFrom,
      postcodeTo,
      priority,
    })),
    onSiteMinimumCents: catalog.onSiteMinimumCents,
    maxPreferenceDaysAhead: 365,
    timezone: "Europe/Brussels",
  };
}

/** The public data of the root route match, for `head` functions (they receive all matches). */
export function siteDataFromMatches(
  matches: readonly { loaderData?: unknown }[],
): PublicSiteData | null {
  const root = matches[0]?.loaderData as { site?: PublicSiteData } | undefined;
  return root?.site ?? null;
}
