/**
 * Price indication: the server's own calculation with packages/domain on the live catalogue.
 * Nothing is stored. Rule violations are reported, not thrown: a quote is an indication.
 */
import {
  quote,
  resolveZone,
  selectionViolations,
  totalDuration,
  type Catalog,
  type Quote,
} from "../../../packages/domain/src/index.ts";
import type { Executor } from "../db/client.ts";
import { ApiError, toApiViolation } from "../http/errors.ts";
import { loadCatalog, loadDurationEntries } from "../repositories/catalog.ts";
import type { QuoteInput } from "../schemas/public.ts";
import { catalogVersion } from "./catalog.service.ts";

/** The public JSON shape of a domain quote. */
export function presentQuote(result: Quote) {
  return {
    lines: result.lines.map((line) => ({
      service: line.service.slug,
      name: line.service.name,
      role: line.service.role,
      priceKind: line.priceKind,
      amountCents: line.amountCents,
    })),
    notOffered: result.notOffered,
    servicesSubtotalCents: result.servicesSubtotalCents,
    zone: result.zone
      ? { slug: result.zone.slug, name: result.zone.name, feeCents: result.zone.feeCents }
      : null,
    travelFeeCents: result.travelFeeCents,
    minimum: result.minimum,
    priceKind: result.priceKind,
    totalCents: result.totalCents,
    vatIncluded: true,
  };
}

export async function calculateQuote(db: Executor, input: QuoteInput) {
  const catalog: Catalog = await loadCatalog(db);
  const vehicle = catalog.vehicles.find((v) => v.slug === input.vehicle);
  if (!vehicle) {
    throw new ApiError(400, "VALIDATION_ERROR", "Controleer de ingevulde gegevens.", {
      fields: { vehicle: "Kies een geldige voertuigcategorie." },
    });
  }
  const onSite = input.location === "on_site";
  const zone = onSite && input.postcode ? resolveZone(catalog, input.postcode) : null;
  const selection = {
    services: [...new Set(input.services)],
    vehicle: vehicle.slug,
    location: input.location,
    zone: zone?.slug ?? null,
    coveredGarage: input.coveredGarage,
  };
  const result = quote(catalog, selection);
  const violations = selectionViolations(catalog, selection).map((v) =>
    toApiViolation(v, Boolean(input.postcode)),
  );
  const duration = totalDuration(
    await loadDurationEntries(db),
    result.lines.map((l) => l.service.slug),
    vehicle.slug,
    input.location,
  );
  return {
    catalogVersion: await catalogVersion(db),
    location: input.location,
    postcode: onSite ? (input.postcode ?? null) : null,
    vehicle: { slug: vehicle.slug, name: vehicle.name },
    ...presentQuote(result),
    duration: {
      totalMinutes: duration.minutes,
      configured: duration.minutes !== null,
      /** Informative only; a missing duration never blocks a request. */
      missingServices: duration.missing,
    },
    violations,
  };
}
