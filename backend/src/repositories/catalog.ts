/**
 * Reads the live catalogue from PostgreSQL in the shape of packages/domain, so the server uses the
 * same pricing, combination, zone and duration rules as the website.
 */
import { and, eq } from "drizzle-orm";
import type { Catalog, DurationEntry } from "../../../packages/domain/src/index.ts";
import type { Executor } from "../db/client.ts";
import {
  businessSettings,
  postcodeZoneRules,
  serviceCategories,
  serviceDurations,
  serviceOffers,
  services,
  travelZones,
  vehicleCategories,
} from "../db/schema/index.ts";

/** Bookable catalogue: inactive or non-bookable services, inactive vehicles and zones are left out. */
export async function loadCatalog(db: Executor): Promise<Catalog> {
  // Sequential on purpose: inside a transaction all queries share one connection.
  const vehicles = await db
    .select()
    .from(vehicleCategories)
    .where(eq(vehicleCategories.active, true))
    .orderBy(vehicleCategories.sortOrder);
  const categories = await db.select().from(serviceCategories).orderBy(serviceCategories.sortOrder);
  const serviceRows = await db
    .select({ service: services, categorySlug: serviceCategories.slug })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(and(eq(services.active, true), eq(services.bookable, true)))
    .orderBy(services.sortOrder);
  const offerRows = await db
    .select({
      service: services.slug,
      vehicle: vehicleCategories.slug,
      location: serviceOffers.location,
      available: serviceOffers.available,
      priceKind: serviceOffers.priceKind,
      amountCents: serviceOffers.amountCents,
    })
    .from(serviceOffers)
    .innerJoin(services, eq(serviceOffers.serviceId, services.id))
    .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id));
  const zones = await db
    .select()
    .from(travelZones)
    .where(eq(travelZones.active, true))
    .orderBy(travelZones.sortOrder);
  const rules = await db
    .select({
      zone: travelZones.slug,
      postcodeFrom: postcodeZoneRules.postcodeFrom,
      postcodeTo: postcodeZoneRules.postcodeTo,
      priority: postcodeZoneRules.priority,
      note: postcodeZoneRules.note,
    })
    .from(postcodeZoneRules)
    .innerJoin(travelZones, eq(postcodeZoneRules.zoneId, travelZones.id))
    .where(and(eq(postcodeZoneRules.active, true), eq(travelZones.active, true)));
  const settings = await db.select().from(businessSettings).where(eq(businessSettings.id, 1));
  const minimum = settings[0]?.onSiteMinimumCents;
  if (minimum === undefined)
    throw new Error("business_settings is empty: run the catalogue seed first");

  const bookable = new Set(serviceRows.map((row) => row.service.slug));
  const activeVehicles = new Set(vehicles.map((v) => v.slug));
  return {
    vehicles: vehicles.map((v) => ({
      slug: v.slug,
      name: v.name,
      description: v.description,
      examples: v.examples,
      sortOrder: v.sortOrder,
    })),
    serviceCategories: categories.map((c) => ({
      slug: c.slug,
      name: c.name,
      description: c.description,
      sortOrder: c.sortOrder,
    })),
    services: serviceRows.map(({ service, categorySlug }) => ({
      slug: service.slug,
      name: service.name,
      categorySlug,
      role: service.role,
      exclusiveGroup: service.exclusiveGroup,
      requiresCoveredGarageOnSite: service.requiresCoveredGarageOnSite,
      description: service.description,
      sortOrder: service.sortOrder,
    })),
    offers: offerRows.filter((o) => bookable.has(o.service) && activeVehicles.has(o.vehicle)),
    zones: zones.map((z) => ({
      slug: z.slug,
      name: z.name,
      feeCents: z.feeCents,
      sortOrder: z.sortOrder,
    })),
    zoneRules: rules,
    onSiteMinimumCents: minimum,
  };
}

/** Configured durations; an empty result means nothing is configured (no defaults exist). */
export async function loadDurationEntries(db: Executor): Promise<DurationEntry[]> {
  return db
    .select({
      service: services.slug,
      vehicle: vehicleCategories.slug,
      location: serviceDurations.location,
      minutes: serviceDurations.durationMinutes,
    })
    .from(serviceDurations)
    .innerJoin(services, eq(serviceDurations.serviceId, services.id))
    .leftJoin(vehicleCategories, eq(serviceDurations.vehicleCategoryId, vehicleCategories.id));
}
