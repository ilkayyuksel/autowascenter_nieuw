/**
 * Initial catalogue: the current price board of the website, in cents including VAT.
 *
 * Source of every value: the website as published in F1.5/F1.6 (src/lib/booking.ts,
 * detail-prices.tsx, service-content.ts). This module is now the single source for both the
 * website and the database seed. Nothing here is taken from the old repository, and there are
 * no treatment durations: durations are set by the owner later and stay unset until then.
 */
import type {
  Catalog,
  LocationType,
  PostcodeZoneRule,
  ServiceCategory,
  ServiceDefinition,
  ServiceOffer,
  TravelZone,
  VehicleCategory,
} from "./catalog.ts";

export const vehicleSlugs = ["compact", "suv", "large", "camper"] as const;
export type VehicleSlug = (typeof vehicleSlugs)[number];

export const vehicleCategories: readonly VehicleCategory[] = [
  {
    slug: "compact",
    name: "Stadswagen / compact",
    description: "Stadswagen, hatchback of compacte berline. Bijvoorbeeld Polo, Clio, Golf of A3.",
    examples: "Polo, Clio, Golf, A3",
    sortOrder: 1,
  },
  {
    slug: "suv",
    name: "SUV / crossover",
    description: "SUV of crossover. Bijvoorbeeld X1, X3, GLC, Tiguan of Q5.",
    examples: "X1, X3, GLC, Tiguan, Q5",
    sortOrder: 2,
  },
  {
    slug: "large",
    name: "Grote SUV / bestelwagen",
    description: "Grote SUV of bestelwagen. Bijvoorbeeld X5, Q7, Range Rover of Transit Custom.",
    examples: "X5, Q7, Range Rover, Transit Custom",
    sortOrder: 3,
  },
  {
    slug: "camper",
    name: "Caravan / mobilhome",
    description: "Caravan of mobilhome. Prijs en mogelijkheden bespreken we persoonlijk.",
    examples: "Caravan, mobilhome",
    sortOrder: 4,
  },
];

export const serviceCategories: readonly ServiceCategory[] = [
  {
    slug: "interieur",
    name: "Dieptereiniging interieur",
    description:
      "Zetels, tapijten, panelen, naden en moeilijk bereikbare plekken grondig gereinigd. De prijs hangt af van de grootte van je wagen.",
    sortOrder: 1,
  },
  {
    slug: "exterieur",
    name: "Dieptereiniging exterieur",
    description:
      "Verder dan een wasbeurt: aandacht voor teer, vliegroest en een kleibehandeling van de lak.",
    sortOrder: 2,
  },
  {
    slug: "extra",
    name: "Extra behandelingen",
    description:
      "Gerichte behandelingen als aanvulling. Op locatie alleen in combinatie met een andere exclusieve behandeling.",
    sortOrder: 3,
  },
  {
    slug: "polijsten",
    name: "Polijsten",
    description:
      "Eén, twee of drie stappen, afgestemd op de staat van de lak. Je kiest één polijstbehandeling; de grootte en staat van de lak bepalen de eindprijs.",
    sortOrder: 4,
  },
  {
    slug: "coating",
    name: "Coating",
    description:
      "Langdurige bescherming voor lak, velgen en ruiten. Op locatie uitsluitend in een overdekte, stofvrije garage.",
    sortOrder: 5,
  },
];

type ServiceRow = Omit<ServiceDefinition, "sortOrder"> & {
  /** Board price at the Detailcenter and on location, in cents; null = on request. */
  detailcenterCents: number | null;
  onSiteCents: number | null;
  /** "from" prices: the final price depends on size and condition. */
  fromPrice: boolean;
};

const polish = "polish";

const serviceRows: readonly ServiceRow[] = [
  {
    slug: "interior",
    name: "Diep clean interieur",
    categorySlug: "interieur",
    role: "main",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description:
      "Dieptereiniging van het interieur, met aandacht voor bekleding en moeilijk bereikbare plekken.",
    detailcenterCents: 14900,
    onSiteCents: 16500,
    fromPrice: false,
  },
  {
    slug: "exterior",
    name: "Diep clean exterieur",
    categorySlug: "exterieur",
    role: "main",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description:
      "Dieptereiniging van het exterieur met aandacht voor teer, vliegroest en kleibehandeling.",
    detailcenterCents: 7900,
    onSiteCents: 8900,
    fromPrice: false,
  },
  {
    slug: "seats",
    name: "Zetels dieptereiniging",
    categorySlug: "extra",
    role: "extra",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description:
      "Gerichte dieptereiniging van de zetels. Op locatie alleen samen met een andere exclusieve dienst.",
    detailcenterCents: 6900,
    onSiteCents: 7900,
    fromPrice: false,
  },
  {
    slug: "engine",
    name: "Motorruimte reinigen",
    categorySlug: "extra",
    role: "extra",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description: "Reiniging van de motorruimte. Vanafprijs volgens het prijsbord.",
    detailcenterCents: 5500,
    onSiteCents: 5900,
    fromPrice: true,
  },
  {
    slug: "odour",
    name: "Interieur ontgeuren",
    categorySlug: "extra",
    role: "extra",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description:
      "Een behandeling om het interieur op te frissen; bespreek de oorzaak van geuren vooraf.",
    detailcenterCents: 6900,
    onSiteCents: 7500,
    fromPrice: false,
  },
  {
    slug: "residue",
    name: "Stickers, lijmresten en veel hondenharen verwijderen",
    categorySlug: "extra",
    role: "extra",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: false,
    description: "Stickers, lijmresten en veel hondenharen verwijderen. Prijs op aanvraag.",
    detailcenterCents: null,
    onSiteCents: null,
    fromPrice: false,
  },
  {
    slug: "polish-1",
    name: "1 stap polijsten",
    categorySlug: "polijsten",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: false,
    description:
      "Eén stap polijsten voor meer glans, vanafprijs volgens grootte en staat van de lak.",
    detailcenterCents: 29900,
    onSiteCents: 32900,
    fromPrice: true,
  },
  {
    slug: "polish-1-coat",
    name: "1 stap polijsten + coating",
    categorySlug: "coating",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: true,
    description:
      "Eén stap polijsten met coating. Op locatie is een overdekte, stofvrije garage vereist.",
    detailcenterCents: 54900,
    onSiteCents: 59900,
    fromPrice: true,
  },
  {
    slug: "polish-2",
    name: "2 stappen polijsten",
    categorySlug: "polijsten",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: false,
    description:
      "Twee stappen polijsten, afgestemd op oppervlakkige krasjes en de staat van de lak.",
    detailcenterCents: 49900,
    onSiteCents: 54900,
    fromPrice: true,
  },
  {
    slug: "polish-2-coat",
    name: "2 stappen polijsten + coating",
    categorySlug: "coating",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: true,
    description:
      "Twee stappen polijsten met coating. Vanafprijs volgens grootte en staat van de lak.",
    detailcenterCents: 79900,
    onSiteCents: 87900,
    fromPrice: true,
  },
  {
    slug: "polish-3",
    name: "3 stappen polijsten",
    categorySlug: "polijsten",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: false,
    description:
      "Drie stappen polijsten voor een intensieve lakverzorging. Vanafprijs volgens het prijsbord.",
    detailcenterCents: 69900,
    onSiteCents: 76900,
    fromPrice: true,
  },
  {
    slug: "polish-3-coat",
    name: "3 stappen polijsten + coating",
    categorySlug: "coating",
    role: "main",
    exclusiveGroup: polish,
    requiresCoveredGarageOnSite: true,
    description:
      "Drie stappen polijsten met coating. Werkplek en gewenste afwerking worden vooraf besproken.",
    detailcenterCents: 99900,
    onSiteCents: 109900,
    fromPrice: true,
  },
  {
    slug: "wheels",
    name: "Velgen coating",
    categorySlug: "coating",
    role: "main",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: true,
    description: "Velgen coating. Op locatie uitsluitend in een overdekte, stofvrije garage.",
    detailcenterCents: 24900,
    onSiteCents: 27500,
    fromPrice: false,
  },
  {
    slug: "glass",
    name: "Ruiten coating",
    categorySlug: "coating",
    role: "main",
    exclusiveGroup: null,
    requiresCoveredGarageOnSite: true,
    description:
      "Ruiten coating vanaf de prijs op het prijsbord. Op locatie is een overdekte, stofvrije garage vereist.",
    detailcenterCents: 5900,
    onSiteCents: 6500,
    fromPrice: true,
  },
];

/** The only service whose board price depends on the vehicle category. */
const interiorByVehicle: Partial<Record<VehicleSlug, Record<LocationType, number>>> = {
  compact: { detailcenter: 14900, on_site: 16500 },
  suv: { detailcenter: 17900, on_site: 19900 },
  large: { detailcenter: 20900, on_site: 22900 },
};

/** Vehicle categories for which every treatment is priced on request (caravan / mobilhome). */
const onRequestVehicles: readonly VehicleSlug[] = ["camper"];

export const services: readonly ServiceDefinition[] = serviceRows.map((row, index) => ({
  slug: row.slug,
  name: row.name,
  categorySlug: row.categorySlug,
  role: row.role,
  exclusiveGroup: row.exclusiveGroup,
  requiresCoveredGarageOnSite: row.requiresCoveredGarageOnSite,
  description: row.description,
  sortOrder: index + 1,
}));

function offerFor(row: ServiceRow, vehicle: VehicleSlug, location: LocationType): ServiceOffer {
  const base = { service: row.slug, vehicle, location, available: true };
  const boardCents =
    row.slug === "interior"
      ? (interiorByVehicle[vehicle]?.[location] ?? null)
      : location === "detailcenter"
        ? row.detailcenterCents
        : row.onSiteCents;
  if (onRequestVehicles.includes(vehicle) || boardCents === null) {
    return { ...base, priceKind: "on_request", amountCents: null };
  }
  return { ...base, priceKind: row.fromPrice ? "from" : "exact", amountCents: boardCents };
}

/**
 * Every service is offered for every vehicle category at both locations, exactly as the
 * website does today: 14 services × 4 vehicle categories × 2 locations = 112 offers.
 * Combination rules (garage, extras on location, minimum) are rules, not missing offers.
 */
export const offers: readonly ServiceOffer[] = serviceRows.flatMap((row) =>
  vehicleSlugs.flatMap((vehicle) =>
    (["detailcenter", "on_site"] as const).map((loc) => offerFor(row, vehicle, loc)),
  ),
);

export const zoneSlugs = ["local", "waasland", "cities", "central", "coast"] as const;
export type ZoneSlug = (typeof zoneSlugs)[number];

export const travelZones: readonly TravelZone[] = [
  { slug: "local", name: "Tot 10 km", feeCents: 0, sortOrder: 1 },
  { slug: "waasland", name: "Waasland", feeCents: 1500, sortOrder: 2 },
  { slug: "cities", name: "Antwerpen, Gent, Aalst en Mechelen", feeCents: 3000, sortOrder: 3 },
  { slug: "central", name: "Brussel en Leuven", feeCents: 4500, sortOrder: 4 },
  { slug: "coast", name: "Kust, Brugge, Knokke-Heist en Oostende", feeCents: 6000, sortOrder: 5 },
];

const single = (postcode: number, zone: ZoneSlug, note: string): PostcodeZoneRule => ({
  zone,
  postcodeFrom: postcode,
  postcodeTo: postcode,
  priority: 10,
  note,
});

/**
 * Postcode rules equal to the website's zone logic. These are configurable postcode rules,
 * not a distance calculation: postcode 9100 is mapped to the €0 zone, which is not a proof
 * that it lies within 10 km.
 */
export const postcodeZoneRules: readonly PostcodeZoneRule[] = [
  single(9200, "cities", "Dendermonde (vaste gemeente)"),
  single(9830, "cities", "Sint-Martens-Latem (vaste gemeente)"),
  single(9840, "cities", "De Pinte (vaste gemeente)"),
  single(2930, "cities", "Brasschaat (vaste gemeente)"),
  single(2900, "cities", "Schoten (vaste gemeente)"),
  single(2950, "cities", "Kapellen (vaste gemeente)"),
  single(3080, "cities", "Tervuren (vaste gemeente)"),
  single(1640, "cities", "Sint-Genesius-Rode (vaste gemeente)"),
  single(1180, "cities", "Ukkel (vaste gemeente)"),
  {
    zone: "local",
    postcodeFrom: 9100,
    postcodeTo: 9100,
    priority: 20,
    note: "Sint-Niklaas: postcoderegel, geen afstandsberekening",
  },
  { zone: "waasland", postcodeFrom: 9100, postcodeTo: 9190, priority: 30, note: "Waasland" },
  { zone: "cities", postcodeFrom: 2000, postcodeTo: 2199, priority: 40, note: "Antwerpen" },
  { zone: "cities", postcodeFrom: 2800, postcodeTo: 2899, priority: 40, note: "Mechelen" },
  { zone: "cities", postcodeFrom: 9000, postcodeTo: 9099, priority: 40, note: "Gent" },
  { zone: "cities", postcodeFrom: 9300, postcodeTo: 9399, priority: 40, note: "Aalst" },
  { zone: "central", postcodeFrom: 1000, postcodeTo: 1299, priority: 40, note: "Brussel" },
  { zone: "central", postcodeFrom: 3000, postcodeTo: 3099, priority: 40, note: "Leuven" },
  {
    zone: "coast",
    postcodeFrom: 8000,
    postcodeTo: 8999,
    priority: 40,
    note: "Kust, Brugge, Knokke-Heist, Oostende",
  },
];

export const ON_SITE_MINIMUM_CENTS = 15000;

export const initialCatalog: Catalog = {
  vehicles: vehicleCategories,
  serviceCategories,
  services,
  offers,
  zones: travelZones,
  zoneRules: postcodeZoneRules,
  onSiteMinimumCents: ON_SITE_MINIMUM_CENTS,
};

/** Price kind of a service as shown on the website board (the compact Detailcenter offer). */
export function boardPriceKind(serviceSlug: string): "exact" | "from" | "on_request" {
  const row = serviceRows.find((r) => r.slug === serviceSlug);
  if (!row || row.detailcenterCents === null) return "on_request";
  return row.fromPrice ? "from" : "exact";
}
