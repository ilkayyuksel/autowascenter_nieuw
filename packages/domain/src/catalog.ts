/**
 * Catalogue types shared by the website and the backend. Amounts are integer euro cents,
 * VAT included. A catalogue is plain data: the website uses `initialCatalog`, the backend
 * builds the same shape from PostgreSQL.
 */

export const locationTypes = ["detailcenter", "on_site"] as const;
export type LocationType = (typeof locationTypes)[number];

export const priceKinds = ["exact", "from", "on_request"] as const;
export type PriceKind = (typeof priceKinds)[number];
export const serviceRoles = ["main", "extra"] as const;
export type ServiceRole = (typeof serviceRoles)[number];

export interface VehicleCategory {
  slug: string;
  name: string;
  description: string;
  examples: string;
  sortOrder: number;
}

export interface ServiceCategory {
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
}

export interface ServiceDefinition {
  slug: string;
  name: string;
  categorySlug: string;
  role: ServiceRole;
  /** Services sharing a group are mutually exclusive in one request (e.g. "polish"). */
  exclusiveGroup: string | null;
  /** On location only possible in a covered, dust-free garage (coatings). */
  requiresCoveredGarageOnSite: boolean;
  description: string;
  sortOrder: number;
}

/** Offer of one service for one vehicle category at one location type. */
export interface ServiceOffer {
  service: string;
  vehicle: string;
  location: LocationType;
  available: boolean;
  priceKind: PriceKind;
  /** null exactly when priceKind is "on_request". */
  amountCents: number | null;
}

export interface TravelZone {
  slug: string;
  name: string;
  feeCents: number;
  sortOrder: number;
}

/** Postcode range mapped to a zone. Lowest priority wins, then the narrowest range. */
export interface PostcodeZoneRule {
  zone: string;
  postcodeFrom: number;
  postcodeTo: number;
  priority: number;
  note: string;
}

export interface Catalog {
  vehicles: readonly VehicleCategory[];
  serviceCategories: readonly ServiceCategory[];
  services: readonly ServiceDefinition[];
  offers: readonly ServiceOffer[];
  zones: readonly TravelZone[];
  zoneRules: readonly PostcodeZoneRule[];
  /** Minimum amount of services on location, travel fee excluded. */
  onSiteMinimumCents: number;
}

export function findService(catalog: Catalog, slug: string) {
  return catalog.services.find((s) => s.slug === slug);
}

export function findOffer(
  catalog: Catalog,
  service: string,
  vehicle: string,
  location: LocationType,
) {
  return catalog.offers.find(
    (o) => o.service === service && o.vehicle === vehicle && o.location === location,
  );
}

/** Offer that may be chosen: present and available. Anything else is "not offered", never €0. */
export function availableOffer(
  catalog: Catalog,
  service: string,
  vehicle: string,
  location: LocationType,
) {
  const offer = findOffer(catalog, service, vehicle, location);
  return offer?.available ? offer : undefined;
}

/** Plain euro notation for messages ("150", "72.5"), identical to the previous frontend wording. */
export const plainEuros = (cents: number) => String(cents / 100);

/**
 * Structural problems in a catalogue: duplicate keys, dangling references, prices that are not
 * whole non-negative cents or that contradict their price kind. An empty list means consistent.
 */
export function catalogProblems(catalog: Catalog): string[] {
  const problems: string[] = [];
  const duplicates = (label: string, keys: readonly string[]) => {
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) problems.push(`duplicate ${label}: ${key}`);
      seen.add(key);
    }
    return seen;
  };
  const vehicles = duplicates(
    "vehicle",
    catalog.vehicles.map((v) => v.slug),
  );
  const categories = duplicates(
    "service category",
    catalog.serviceCategories.map((c) => c.slug),
  );
  const services = duplicates(
    "service",
    catalog.services.map((s) => s.slug),
  );
  const zones = duplicates(
    "zone",
    catalog.zones.map((z) => z.slug),
  );
  duplicates(
    "offer",
    catalog.offers.map((o) => `${o.service}/${o.vehicle}/${o.location}`),
  );
  duplicates(
    "zone rule",
    catalog.zoneRules.map((r) => `${r.postcodeFrom}-${r.postcodeTo}@${r.priority}`),
  );
  const cents = (value: number) => Number.isSafeInteger(value) && value >= 0;

  for (const s of catalog.services) {
    if (!categories.has(s.categorySlug))
      problems.push(`service ${s.slug}: unknown category ${s.categorySlug}`);
  }
  for (const o of catalog.offers) {
    const key = `${o.service}/${o.vehicle}/${o.location}`;
    if (!services.has(o.service)) problems.push(`offer ${key}: unknown service`);
    if (!vehicles.has(o.vehicle)) problems.push(`offer ${key}: unknown vehicle`);
    if (!locationTypes.includes(o.location)) problems.push(`offer ${key}: unknown location`);
    if ((o.priceKind === "on_request") !== (o.amountCents === null))
      problems.push(`offer ${key}: amount contradicts ${o.priceKind}`);
    if (o.amountCents !== null && !cents(o.amountCents))
      problems.push(`offer ${key}: amount is not whole cents`);
  }
  for (const z of catalog.zones)
    if (!cents(z.feeCents)) problems.push(`zone ${z.slug}: fee is not whole cents`);
  for (const r of catalog.zoneRules) {
    const key = `${r.postcodeFrom}-${r.postcodeTo}`;
    if (!zones.has(r.zone)) problems.push(`zone rule ${key}: unknown zone ${r.zone}`);
    if (!(r.postcodeFrom >= 1000 && r.postcodeTo <= 9999 && r.postcodeFrom <= r.postcodeTo)) {
      problems.push(`zone rule ${key}: invalid range`);
    }
  }
  if (!cents(catalog.onSiteMinimumCents)) problems.push("on-site minimum is not whole cents");
  return problems;
}
