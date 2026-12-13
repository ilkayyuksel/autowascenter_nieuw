/**
 * Website adapter for the booking domain. Prices, combination rules, the on-site minimum, zones
 * and duration precedence are implemented once in `packages/domain`; this module only translates
 * them to the euro amounts and Dutch labels the website has always used.
 */
import {
  allowedSelection as domainAllowedSelection,
  availableOffer,
  boardPriceKind,
  initialCatalog,
  plainEuros,
  quote,
  resolveDuration,
  resolveZone,
  selectionBlock as domainSelectionBlock,
  selectionViolations,
  toggleSelection,
  type DurationEntry,
  type LocationType,
  type VehicleSlug,
  type ZoneSlug,
} from "../../packages/domain/src/index.ts";

const catalog = initialCatalog;

export type BookingLocation = 'Detailcenter' | 'Op locatie';
export const toLocationType = (location: BookingLocation): LocationType =>
  location === 'Detailcenter' ? 'detailcenter' : 'on_site';

export const vehicles = catalog.vehicles.map((v) => ({ id: v.slug as VehicleSlug, name: v.name }));
export type VehicleId = VehicleSlug;
export type Service = {id:string;name:string;category:'Dieptereiniging'|'Extra behandelingen'|'Polijsten en coating';base:number;onLocation:number;from:boolean;coating:boolean;polish:boolean;onRequest?:boolean;/** Default treatment duration set by the owner; null until configured. Per-vehicle or per-location values in serviceDurations take precedence. */durationMinutes:number|null};

const legacyCategory = (categorySlug: string): Service['category'] =>
  categorySlug === 'extra'
    ? 'Extra behandelingen'
    : categorySlug === 'interieur' || categorySlug === 'exterieur'
      ? 'Dieptereiniging'
      : 'Polijsten en coating';
/** Board price shown for a service: the compact-vehicle offer (0 when on request). */
const boardEuros = (service: string, location: LocationType) =>
  (availableOffer(catalog, service, 'compact', location)?.amountCents ?? 0) / 100;

export const services: Service[] = catalog.services.map((s) => ({
  id: s.slug,
  name: s.name,
  category: legacyCategory(s.categorySlug),
  base: boardEuros(s.slug, 'detailcenter'),
  onLocation: boardEuros(s.slug, 'on_site'),
  from: boardPriceKind(s.slug) === 'from',
  coating: s.requiresCoveredGarageOnSite,
  polish: s.exclusiveGroup === 'polish',
  ...(boardPriceKind(s.slug) === 'on_request' ? { onRequest: true } : {}),
  durationMinutes: null,
}));
const serviceById = new Map(services.map((s) => [s.id, s]));
const knownIds = (ids: readonly string[]) => ids.filter((id) => serviceById.has(id));

export type ZoneId = ZoneSlug;
export const zones = catalog.zones.map((z) => ({ id: z.slug as ZoneId, name: z.name, fee: z.feeCents / 100 }));
/** Minimum service amount for on-location work, excluding the travel fee. */
export const ON_LOCATION_MINIMUM = catalog.onSiteMinimumCents / 100;
/** Municipalities whose zone the owner set explicitly (the priority-10 single-postcode rules). */
export const municipalityZones: Record<string, ZoneId> = Object.fromEntries(
  catalog.zoneRules
    .filter((r) => r.priority === 10 && r.postcodeFrom === r.postcodeTo)
    .map((r) => [String(r.postcodeFrom), r.zone as ZoneId]),
);
export function suggestZone(postcode: string): ZoneId | '' {
  return (resolveZone(catalog, postcode)?.slug as ZoneId | undefined) ?? '';
}
export function priceFor(service: Service, vehicle: VehicleId, location: BookingLocation): number | null {
  const offer = availableOffer(catalog, service.id, vehicle, toLocationType(location));
  return offer && offer.amountCents !== null ? offer.amountCents / 100 : null;
}
export function toggleService(ids: string[], id: string): string[] {
  return toggleSelection(catalog, ids, id);
}
export function quoteFor(ids: string[], vehicle: VehicleId, location: BookingLocation, zone: ZoneId | '') {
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
export function serviceErrors(ids: string[], vehicle: VehicleId, location: BookingLocation, garage: boolean) {
  const violations = selectionViolations(catalog, {
    services: knownIds(ids),
    vehicle,
    location: toLocationType(location),
    zone: null,
    coveredGarage: garage,
  });
  const errors: string[] = [];
  for (const v of violations) {
    if (v.code === 'no_services') errors.push('Kies minstens één exclusieve dienst.');
    if (v.code === 'extra_requires_main_on_site')
      errors.push('Extra behandelingen op locatie kunnen alleen samen met een andere exclusieve dienst.');
    if (v.code === 'covered_garage_required')
      errors.push('Coating op locatie vereist een overdekte, stofvrije garage. Bevestig dat deze beschikbaar is.');
    if (v.code === 'on_site_minimum_not_met')
      errors.push(
        `Minimumopdracht op locatie: €${plainEuros(v.minimumCents)} aan diensten, exclusief verplaatsing. Voeg nog €${plainEuros(v.shortfallCents)} aan diensten toe.`,
      );
  }
  return errors;
}
export function dateKey(date:Date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
/** Legacy fixed example times from the Lovable prototype. Not used by the booking wizard: real availability does not exist yet and must come from the backend. */
export function availableSlots(date:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return [];
 const day=new Date(date+'T12:00:00').getDate();
 if(day%7===0)return [];
 return day%2===0?['09:00','13:00','15:30']:['10:00','13:30','16:00'];
}
/** Euro amount in Belgian notation; whole amounts without cents (€ 20), others with two decimals (€ 72,50). */
export const euros=(n:number)=>new Intl.NumberFormat('nl-BE',{style:'currency',currency:'EUR',minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2}).format(n);

/** Duration in minutes per service, vehicle category and optionally location. Empty until the owner supplies real durations. */
export type LocationDurations=Partial<Record<BookingLocation,number>>;
export type DurationTable=Partial<Record<string,Partial<Record<VehicleId,number|LocationDurations>>>>;
export const serviceDurations:DurationTable={};

/** Translates the admin demo table into domain duration entries (the domain owns the precedence). */
function durationEntries(table: DurationTable, serviceId: string): DurationEntry[] {
  const entries: DurationEntry[] = [];
  for (const [vehicle, value] of Object.entries(table[serviceId] ?? {})) {
    if (typeof value === 'number') entries.push({ service: serviceId, vehicle, location: null, minutes: value });
    else if (value)
      for (const [location, minutes] of Object.entries(value))
        if (typeof minutes === 'number')
          entries.push({ service: serviceId, vehicle, location: toLocationType(location as BookingLocation), minutes });
  }
  const fallback = serviceById.get(serviceId)?.durationMinutes;
  if (typeof fallback === 'number') entries.push({ service: serviceId, vehicle: null, location: null, minutes: fallback });
  return entries;
}
export function durationFor(serviceId:string,vehicle:VehicleId,table:DurationTable=serviceDurations,location?:BookingLocation):number|null{
  const entries = durationEntries(table, serviceId);
  if (location) return resolveDuration(entries, serviceId, vehicle, toLocationType(location))?.minutes ?? null;
  // Location not chosen yet: show the Detailcenter duration, else the on-site one. Never a default.
  return (
    resolveDuration(entries, serviceId, vehicle, 'detailcenter') ?? resolveDuration(entries, serviceId, vehicle, 'on_site')
  )?.minutes ?? null;
}
export function totalDuration(ids:string[],vehicle:VehicleId,table:DurationTable=serviceDurations,location?:BookingLocation):number|null{if(!ids.length)return null;let sum=0;for(const id of ids){const d=durationFor(id,vehicle,table,location);if(d===null)return null;sum+=d;}return sum;}
export function formatDuration(minutes:number|null):string{
 if(minutes===null)return 'Duur niet ingesteld';
 const hours=Math.floor(minutes/60);const rest=minutes%60;
 return hours?`${hours} u${rest?` ${rest} min`:''}`:`${rest} min`;
}
export function outsideServiceArea(postcode:string){return /^\d{4}$/.test(postcode)&&suggestZone(postcode)==='';}

// ---------------------------------------------------------------------------
// Booking wizard rules (F1.6). The rules themselves live in packages/domain;
// the wizard UI and tests read these functions only.
// ---------------------------------------------------------------------------

/** Plain-language help per vehicle category; the examples come from the carwash price board. */
export const vehicleHints = Object.fromEntries(catalog.vehicles.map((v) => [v.slug, v.description])) as Record<
  VehicleId,
  string
>;

export const isExtra = (service: Service) => service.category === "Extra behandelingen";

/** Why a service cannot be picked right now, or null when it can. */
export function selectionBlock(
  service: Service,
  ids: readonly string[],
  location: BookingLocation,
  garage: boolean | null,
): string | null {
  const block = domainSelectionBlock(catalog, service.id, ids, toLocationType(location), garage);
  if (block === "coating_requires_covered_garage")
    return "Coating op locatie kan alleen in een overdekte, stofvrije garage.";
  if (block === "extra_requires_main_on_site") return "Op locatie alleen samen met een andere exclusieve behandeling.";
  return null;
}

/** Drops choices that a later change (location, garage answer) made impossible. */
export function allowedSelection(
  ids: readonly string[],
  location: BookingLocation,
  garage: boolean | null,
): string[] {
  return domainAllowedSelection(catalog, ids, toLocationType(location), garage);
}

export type QuoteKind = "empty" | "exact" | "from" | "on-request" | "zone-missing";

export type BookingQuote = {
  lines: { service: Service; price: number | null }[];
  /** Sum of the known service prices; never includes the travel fee. */
  servicesSubtotal: number;
  zone: (typeof zones)[number] | null;
  /** Travel fee; null on location while no zone is known. Always 0 at the Detailcenter. */
  travelFee: number | null;
  minimum: { applies: boolean; met: boolean | null; shortfall: number };
  /** Grand total, or null when part of the price is on request or the zone is unknown. */
  total: number | null;
  kind: QuoteKind;
};

const toEuros = (cents: number | null) => (cents === null ? null : cents / 100);

/** Price indication for a booking request, following the price board exactly. */
export function bookingQuote(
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
    return service ? [{ service, price: toEuros(line.amountCents) }] : [];
  });
  // A service that is not offered has no price: the website shows it as "op aanvraag", never €0.
  const kind: QuoteKind =
    q.kind === "on_request" || q.kind === "not_offered" ? "on-request" : q.kind === "zone_missing" ? "zone-missing" : q.kind;
  return {
    lines,
    servicesSubtotal: q.servicesSubtotalCents / 100,
    zone: zones.find((z) => z.id === q.zone?.slug) ?? null,
    travelFee: toEuros(q.travelFeeCents),
    minimum: { applies: q.minimum.applies, met: q.minimum.met, shortfall: q.minimum.shortfallCents / 100 },
    total: toEuros(q.totalCents),
    kind,
  };
}

/** Price label for one line: "€ 165", "Vanaf € 299" or "Op aanvraag". */
export function linePrice(line: { service: Service; price: number | null }) {
  if (line.price === null) return "Op aanvraag";
  return `${line.service.from ? "Vanaf " : ""}${euros(line.price)}`;
}
