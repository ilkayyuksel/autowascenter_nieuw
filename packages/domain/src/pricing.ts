import {
  availableOffer,
  type Catalog,
  type LocationType,
  type PriceKind,
  type ServiceDefinition,
  type TravelZone,
} from "./catalog.ts";

export interface SelectionInput {
  services: readonly string[];
  vehicle: string;
  location: LocationType;
  /** Travel zone slug; only relevant on site. */
  zone: string | null;
}

export interface QuoteLine {
  service: ServiceDefinition;
  priceKind: PriceKind;
  /** null when the price is on request. */
  amountCents: number | null;
}

export type QuoteKind = "empty" | "not_offered" | "on_request" | "zone_missing" | "from" | "exact";

export interface Quote {
  /** Selected services that are offered, in catalogue order. */
  lines: QuoteLine[];
  /** Selected slugs that are unknown or not offered for this vehicle and location. */
  notOffered: string[];
  /** Sum of the known amounts ("from" counts as its lower bound); never includes travel. */
  servicesSubtotalCents: number;
  zone: TravelZone | null;
  /** 0 at the Detailcenter; null on site while no zone is known. */
  travelFeeCents: number | null;
  minimum: { applies: boolean; minimumCents: number; met: boolean | null; shortfallCents: number };
  /** Grand total, or null when part of the price is on request, the zone is unknown or a service is not offered. */
  totalCents: number | null;
  /** Price kind of the whole request, or null for empty/incomplete selections. */
  priceKind: PriceKind | null;
  kind: QuoteKind;
}

/** Price indication following the price board exactly. Promotions are never applied automatically. */
export function quote(catalog: Catalog, input: SelectionInput): Quote {
  const selected = new Set(input.services);
  const lines: QuoteLine[] = [];
  for (const service of catalog.services) {
    if (!selected.has(service.slug)) continue;
    const offer = availableOffer(catalog, service.slug, input.vehicle, input.location);
    if (offer) lines.push({ service, priceKind: offer.priceKind, amountCents: offer.amountCents });
  }
  const offered = new Set(lines.map((line) => line.service.slug));
  const notOffered = [...selected].filter((slug) => !offered.has(slug));

  const servicesSubtotalCents = lines.reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
  const onSite = input.location === "on_site";
  const zone = onSite ? (catalog.zones.find((z) => z.slug === input.zone) ?? null) : null;
  const travelFeeCents = onSite ? (zone?.feeCents ?? null) : 0;
  const onRequest = lines.some((line) => line.priceKind === "on_request");
  const applies = onSite && lines.length > 0;
  const met = !applies
    ? true
    : onRequest
      ? null
      : servicesSubtotalCents >= catalog.onSiteMinimumCents;
  const shortfallCents = met === false ? catalog.onSiteMinimumCents - servicesSubtotalCents : 0;

  const kind: QuoteKind =
    lines.length === 0 && notOffered.length === 0
      ? "empty"
      : notOffered.length > 0
        ? "not_offered"
        : onRequest
          ? "on_request"
          : travelFeeCents === null
            ? "zone_missing"
            : lines.some((line) => line.priceKind === "from")
              ? "from"
              : "exact";
  const totalCents =
    kind === "exact" || kind === "from" ? servicesSubtotalCents + (travelFeeCents ?? 0) : null;
  const priceKind: PriceKind | null =
    kind === "exact"
      ? "exact"
      : kind === "from"
        ? "from"
        : kind === "on_request"
          ? "on_request"
          : null;

  return {
    lines,
    notOffered,
    servicesSubtotalCents,
    zone,
    travelFeeCents,
    minimum: { applies, minimumCents: catalog.onSiteMinimumCents, met, shortfallCents },
    totalCents,
    priceKind,
    kind,
  };
}
