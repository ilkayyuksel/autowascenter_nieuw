/**
 * Website adapter for the booking domain. Prices, combination rules, the on-site minimum, zones
 * and duration precedence are implemented once in `packages/domain`; this module only translates
 * them to the euro amounts and Dutch labels the website has always used.
 *
 * F4.7: the catalogue is no longer part of the website. `createBookingModel` builds every
 * catalogue-dependent function from the live API response (src/lib/public-site.ts); components
 * receive the model through `useBookingModel()` (components/autowas/site-data.tsx). Without a
 * catalogue there is no model, and pages show that prices are unavailable: never an old price.
 */
import {
  allowedSelection as domainAllowedSelection,
  availableOffer,
  plainEuros,
  quote,
  resolveDuration,
  resolveZone,
  selectionBlock as domainSelectionBlock,
  selectionViolations,
  toggleSelection,
  type Catalog,
  type DurationEntry,
  type LocationType,
  type PriceKind,
} from "../../packages/domain/src/index.ts";
import { toDomainCatalog, type PublicCatalog } from "./public-site.ts";

export type BookingLocation = "Detailcenter" | "Op locatie";
export const toLocationType = (location: BookingLocation): LocationType =>
  location === "Detailcenter" ? "detailcenter" : "on_site";

/** Vehicle category slug from the catalogue (compact, suv, …); the admin can add others. */
export type VehicleId = string;
/** Travel zone slug from the catalogue. */
export type ZoneId = string;

export type Service = {
  id: string;
  name: string;
  description: string;
  categorySlug: string;
  categoryName: string;
  /** Grouping used by the pre-F4.7 screens (admin demo); derived from the category. */
  category: "Dieptereiniging" | "Extra behandelingen" | "Polijsten en coating";
  role: "main" | "extra";
  /** false: shown on the price board, but it cannot be requested online. */
  bookable: boolean;
  /** Board price (compact vehicle) in euros; 0 when on request. */
  base: number;
  onLocation: number;
  from: boolean;
  coating: boolean;
  polish: boolean;
  onRequest?: boolean;
  /** Default treatment duration set by the owner; null until configured. */
  durationMinutes: number | null;
};
export type Vehicle = { id: VehicleId; name: string; description: string; examples: string };
export type Zone = { id: ZoneId; name: string; fee: number };
export type ServiceCategoryView = { id: string; name: string; description: string };

const legacyCategory = (categorySlug: string, role: string): Service["category"] =>
  role === "extra" || categorySlug === "extra"
    ? "Extra behandelingen"
    : categorySlug === "interieur" || categorySlug === "exterieur"
      ? "Dieptereiniging"
      : "Polijsten en coating";

export type QuoteKind = "empty" | "exact" | "from" | "on-request" | "zone-missing";

export type BookingQuote = {
  lines: { service: Service; price: number | null }[];
  /** Sum of the known service prices; never includes the travel fee. */
  servicesSubtotal: number;
  zone: Zone | null;
  /** Travel fee; null on location while no zone is known. Always 0 at the Detailcenter. */
  travelFee: number | null;
  minimum: { applies: boolean; met: boolean | null; shortfall: number };
  /** Grand total, or null when part of the price is on request or the zone is unknown. */
  total: number | null;
  kind: QuoteKind;
};

const toEuros = (cents: number | null) => (cents === null ? null : cents / 100);

/** Everything the public pages and the wizard need from one catalogue response. */
export function createBookingModel(data: PublicCatalog) {
  /** What the backend prices against: active, bookable services (= `loadCatalog`). */
  const catalog: Catalog = toDomainCatalog(data);
  /** Every visible service, also those that cannot be requested online: for the price board. */
  const display: Catalog = toDomainCatalog(data, { bookableOnly: false });
  const bookable = new Set(catalog.services.map((s) => s.slug));
  const categoryName = new Map(data.serviceCategories.map((c) => [c.slug, c.name]));

  const vehicles: Vehicle[] = data.vehicleCategories.map((v) => ({
    id: v.slug,
    name: v.name,
    description: v.description,
    examples: v.examples,
  }));
  const categories: ServiceCategoryView[] = data.serviceCategories.map((c) => ({
    id: c.slug,
    name: c.name,
    description: c.description,
  }));
  const boardVehicle = vehicles[0]?.id ?? "";
  const boardOffer = (service: string, location: LocationType) =>
    availableOffer(display, service, boardVehicle, location);
  const services: Service[] = display.services.map((s) => {
    const offers = display.offers.filter((o) => o.service === s.slug && o.available);
    const board = boardOffer(s.slug, "detailcenter");
    const onRequest = !board || board.priceKind === "on_request";
    return {
      id: s.slug,
      name: s.name,
      description: s.description,
      categorySlug: s.categorySlug,
      categoryName: categoryName.get(s.categorySlug) ?? "",
      category: legacyCategory(s.categorySlug, s.role),
      role: s.role,
      bookable: bookable.has(s.slug),
      base: (board?.amountCents ?? 0) / 100,
      onLocation: (boardOffer(s.slug, "on_site")?.amountCents ?? 0) / 100,
      from: (board ?? offers[0])?.priceKind === "from",
      coating: s.requiresCoveredGarageOnSite,
      polish: s.exclusiveGroup === "polish",
      ...(onRequest ? { onRequest: true } : {}),
      durationMinutes: null,
    };
  });
  const serviceById = new Map(services.map((s) => [s.id, s]));
  const knownIds = (ids: readonly string[]) => ids.filter((id) => bookable.has(id));
  const zones: Zone[] = catalog.zones.map((z) => ({ id: z.slug, name: z.name, fee: z.feeCents / 100 }));

  function suggestZone(postcode: string): ZoneId | "" {
    return resolveZone(catalog, postcode)?.slug ?? "";
  }

  /** Price in euros, or null when on request or not offered (never € 0 for "not offered"). */
  function priceFor(service: Service, vehicle: VehicleId, location: BookingLocation): number | null {
    const offer = availableOffer(display, service.id, vehicle, toLocationType(location));
    return offer && offer.amountCents !== null ? offer.amountCents / 100 : null;
  }

  function priceKindFor(
    service: Service,
    vehicle: VehicleId,
    location: BookingLocation,
  ): PriceKind | null {
    return availableOffer(display, service.id, vehicle, toLocationType(location))?.priceKind ?? null;
  }

  /** Board label: "€ 149", "vanaf € 299" or "Op aanvraag". */
  function priceLabel(service: Service, vehicle: VehicleId, location: BookingLocation) {
    const price = priceFor(service, vehicle, location);
    if (price === null) return "Op aanvraag";
    return `${priceKindFor(service, vehicle, location) === "from" ? "vanaf " : ""}${euros(price)}`;
  }

  function bookingQuote(
    ids: readonly string[],
    vehicle: VehicleId,
    location: BookingLocation,
    zoneId: ZoneId | "",
  ): BookingQuote {
    const q = quote(catalog, {
      services: knownIds(ids),
      vehicle,
      location: toLocationType(location),
      zone: zoneId || null,
    });
    const lines = q.lines.flatMap((line) => {
      const service = serviceById.get(line.service.slug);
      return service
        ? [{ service: { ...service, from: line.priceKind === "from" }, price: toEuros(line.amountCents) }]
        : [];
    });
    // A service that is not offered has no price: the website shows it as "op aanvraag", never €0.
    const kind: QuoteKind =
      q.kind === "on_request" || q.kind === "not_offered"
        ? "on-request"
        : q.kind === "zone_missing"
          ? "zone-missing"
          : q.kind;
    return {
      lines,
      servicesSubtotal: q.servicesSubtotalCents / 100,
      zone: zones.find((z) => z.id === q.zone?.slug) ?? null,
      travelFee: toEuros(q.travelFeeCents),
      minimum: {
        applies: q.minimum.applies,
        met: q.minimum.met,
        shortfall: q.minimum.shortfallCents / 100,
      },
      total: toEuros(q.totalCents),
      kind,
    };
  }

  function quoteFor(ids: string[], vehicle: VehicleId, location: BookingLocation, zone: ZoneId | "") {
    const q = bookingQuote(ids, vehicle, location, zone);
    const fee = q.travelFee ?? 0;
    return {
      lines: q.lines,
      subtotal: q.servicesSubtotal,
      fee,
      total: q.servicesSubtotal + fee,
      onRequest: q.lines.some((l) => l.price === null),
      from: q.lines.some((l) => l.service.from),
    };
  }

  function serviceErrors(ids: string[], vehicle: VehicleId, location: BookingLocation, garage: boolean) {
    const violations = selectionViolations(catalog, {
      services: knownIds(ids),
      vehicle,
      location: toLocationType(location),
      zone: null,
      coveredGarage: garage,
    });
    const errors: string[] = [];
    for (const v of violations) {
      if (v.code === "no_services") errors.push("Kies minstens één exclusieve dienst.");
      if (v.code === "extra_requires_main_on_site")
        errors.push(
          "Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst.",
        );
      if (v.code === "covered_garage_required")
        errors.push(
          "Coating op locatie vereist een overdekte, stofvrije garage. Bevestig dat deze beschikbaar is.",
        );
      if (v.code === "on_site_minimum_not_met")
        errors.push(
          `Minimumopdracht op locatie: €${plainEuros(v.minimumCents)} aan diensten, exclusief verplaatsing. Voeg nog €${plainEuros(v.shortfallCents)} aan diensten toe.`,
        );
    }
    return errors;
  }

  /** Why a service cannot be picked right now, or null when it can. */
  function selectionBlock(
    service: Service,
    ids: readonly string[],
    location: BookingLocation,
    garage: boolean | null,
  ): string | null {
    if (!bookable.has(service.id)) return "Deze behandeling kan je niet online aanvragen.";
    const block = domainSelectionBlock(catalog, service.id, ids, toLocationType(location), garage);
    if (block === "coating_requires_covered_garage")
      return "Coating op locatie kan alleen in een overdekte, stofvrije garage.";
    if (block === "extra_requires_main_on_site")
      return "Op locatie alleen samen met een andere exclusieve behandeling.";
    return null;
  }

  return {
    /** Content hash of the API catalogue; a new value means new prices or services. */
    revision: data.revision,
    catalog,
    vehicles,
    categories,
    services,
    bookableServices: services.filter((s) => s.bookable),
    zones,
    /** Minimum service amount for on-location work, excluding the travel fee. */
    ON_LOCATION_MINIMUM: catalog.onSiteMinimumCents / 100,
    maxPreferenceDaysAhead: data.maxPreferenceDaysAhead,
    /** Plain-language help per vehicle category. */
    vehicleHints: Object.fromEntries(vehicles.map((v) => [v.id, v.description])) as Record<
      VehicleId,
      string
    >,
    suggestZone,
    outsideServiceArea: (postcode: string) =>
      /^\d{4}$/.test(postcode) && suggestZone(postcode) === "",
    priceFor,
    priceKindFor,
    priceLabel,
    toggleService: (ids: string[], id: string): string[] => toggleSelection(catalog, ids, id),
    quoteFor,
    bookingQuote,
    serviceErrors,
    selectionBlock,
    /** Drops choices that a later change (location, garage answer) made impossible. */
    allowedSelection: (ids: readonly string[], location: BookingLocation, garage: boolean | null) =>
      domainAllowedSelection(catalog, knownIds(ids), toLocationType(location), garage),
    isExtra: (service: Service) => service.role === "extra",
  };
}
export type BookingModel = ReturnType<typeof createBookingModel>;

export function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
/** Legacy fixed example times from the Lovable prototype. Not used by the booking wizard: real availability does not exist yet and must come from the backend. */
export function availableSlots(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const day = new Date(date + "T12:00:00").getDate();
  if (day % 7 === 0) return [];
  return day % 2 === 0 ? ["09:00", "13:00", "15:30"] : ["10:00", "13:30", "16:00"];
}
/** Euro amount in Belgian notation; whole amounts without cents (€ 20), others with two decimals (€ 72,50). */
export const euros = (n: number) =>
  new Intl.NumberFormat("nl-BE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);

/** Duration in minutes per service, vehicle category and optionally location. Empty until the owner supplies real durations. */
export type LocationDurations = Partial<Record<BookingLocation, number>>;
export type DurationTable = Partial<
  Record<string, Partial<Record<VehicleId, number | LocationDurations>>>
>;
/** The admin demo's duration table; the live durations are in PostgreSQL (`service_durations`). */
export const serviceDurations: DurationTable = {};

/** Translates the admin demo table into domain duration entries (the domain owns the precedence). */
function durationEntries(table: DurationTable, serviceId: string): DurationEntry[] {
  const entries: DurationEntry[] = [];
  for (const [vehicle, value] of Object.entries(table[serviceId] ?? {})) {
    if (typeof value === "number")
      entries.push({ service: serviceId, vehicle, location: null, minutes: value });
    else if (value)
      for (const [location, minutes] of Object.entries(value))
        if (typeof minutes === "number")
          entries.push({
            service: serviceId,
            vehicle,
            location: toLocationType(location as BookingLocation),
            minutes,
          });
  }
  return entries;
}
export function durationFor(
  serviceId: string,
  vehicle: VehicleId,
  table: DurationTable = serviceDurations,
  location?: BookingLocation,
): number | null {
  const entries = durationEntries(table, serviceId);
  if (location)
    return resolveDuration(entries, serviceId, vehicle, toLocationType(location))?.minutes ?? null;
  // Location not chosen yet: show the Detailcenter duration, else the on-site one. Never a default.
  return (
    (
      resolveDuration(entries, serviceId, vehicle, "detailcenter") ??
      resolveDuration(entries, serviceId, vehicle, "on_site")
    )?.minutes ?? null
  );
}
export function totalDuration(
  ids: string[],
  vehicle: VehicleId,
  table: DurationTable = serviceDurations,
  location?: BookingLocation,
): number | null {
  if (!ids.length) return null;
  let sum = 0;
  for (const id of ids) {
    const d = durationFor(id, vehicle, table, location);
    if (d === null) return null;
    sum += d;
  }
  return sum;
}
export function formatDuration(minutes: number | null): string {
  if (minutes === null) return "Duur niet ingesteld";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours} u${rest ? ` ${rest} min` : ""}` : `${rest} min`;
}

/** Price label for one line: "€ 165", "Vanaf € 299" or "Op aanvraag". */
export function linePrice(line: { service: Service; price: number | null }) {
  if (line.price === null) return "Op aanvraag";
  return `${line.service.from ? "Vanaf " : ""}${euros(line.price)}`;
}
