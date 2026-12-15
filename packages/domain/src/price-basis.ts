import type { PriceKind } from "./catalog.ts";
import type { Quote } from "./pricing.ts";

/**
 * The catalogue price of a request at one moment: what staff saw when they set the final price.
 * Stored with the final price; before an appointment is confirmed the server calculates the
 * current basis again. A difference means the catalogue changed since the final price was set,
 * so staff must review it (and the customer agree again if the amount changes): an old price is
 * never confirmed silently.
 */
export interface PriceBasis {
  priceKind: PriceKind | null;
  totalCents: number | null;
  servicesSubtotalCents: number;
  travelFeeCents: number | null;
  zone: string | null;
  lines: { service: string; priceKind: PriceKind; amountCents: number | null }[];
  notOffered: string[];
}

export function priceBasis(result: Quote): PriceBasis {
  return {
    priceKind: result.priceKind,
    totalCents: result.totalCents,
    servicesSubtotalCents: result.servicesSubtotalCents,
    travelFeeCents: result.travelFeeCents,
    zone: result.zone?.slug ?? null,
    lines: result.lines
      .map((line) => ({
        service: line.service.slug,
        priceKind: line.priceKind,
        amountCents: line.amountCents,
      }))
      .sort((a, b) => a.service.localeCompare(b.service)),
    notOffered: [...result.notOffered].sort(),
  };
}

const canonical = (basis: PriceBasis) =>
  JSON.stringify([
    basis.priceKind,
    basis.totalCents,
    basis.servicesSubtotalCents,
    basis.travelFeeCents,
    basis.zone,
    [...basis.lines]
      .sort((a, b) => a.service.localeCompare(b.service))
      .map((l) => [l.service, l.priceKind, l.amountCents]),
    [...basis.notOffered].sort(),
  ]);

/** Same prices for the same request; a missing stored basis never matches. */
export function samePriceBasis(
  stored: PriceBasis | null | undefined,
  current: PriceBasis,
): boolean {
  return stored !== null && stored !== undefined && canonical(stored) === canonical(current);
}
