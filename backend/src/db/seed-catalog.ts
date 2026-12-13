/**
 * Idempotent catalogue seed. Inserts only rows that do not exist yet (ON CONFLICT DO NOTHING on the
 * natural keys) and never updates a row, so later admin changes to prices, zones, settings or
 * opening hours survive every re-run. Removing seeded data is done by deactivating it
 * (`active` / `available` = false), not by deleting: a deleted row would be recreated.
 *
 * Source: packages/domain/src/initial-catalog.ts (the website price board) and the business
 * details in src/lib/site.ts. Durations and detailing work hours are never seeded.
 */
import { sql } from "drizzle-orm";
import {
  catalogProblems,
  initialCatalog,
  type Catalog,
} from "../../../packages/domain/src/index.ts";
import { business, openingHours as publishedOpeningHours } from "../../../src/lib/site.ts";
import type { Database } from "./client.ts";
import {
  businessSettings,
  openingHours,
  postcodeZoneRules,
  serviceCategories,
  serviceOffers,
  services,
  travelZones,
  vehicleCategories,
} from "./schema/index.ts";

export interface SeedReport {
  inserted: Record<string, number>;
  totalOffers: number;
}

const isoWeekdays: Record<string, number> = {
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
  Sunday: 7,
};

/** Maximum days ahead for a preferred date: the wizard allows one year (latestPreferredDate). */
const MAX_PREFERENCE_DAYS_AHEAD = 366;

export async function seedCatalog(
  db: Database,
  catalog: Catalog = initialCatalog,
): Promise<SeedReport> {
  const problems = catalogProblems(catalog);
  if (problems.length > 0)
    throw new Error(`Catalogue is inconsistent, nothing seeded:\n${problems.join("\n")}`);

  return db.transaction(async (tx) => {
    const inserted: Record<string, number> = {};

    inserted["vehicle_categories"] = (
      await tx
        .insert(vehicleCategories)
        .values(catalog.vehicles.map((v) => ({ ...v })))
        .onConflictDoNothing({ target: vehicleCategories.slug })
        .returning({ id: vehicleCategories.id })
    ).length;

    inserted["service_categories"] = (
      await tx
        .insert(serviceCategories)
        .values(catalog.serviceCategories.map((c) => ({ ...c })))
        .onConflictDoNothing({ target: serviceCategories.slug })
        .returning({ id: serviceCategories.id })
    ).length;

    const categoryIds = new Map(
      (
        await tx
          .select({ id: serviceCategories.id, slug: serviceCategories.slug })
          .from(serviceCategories)
      ).map((c) => [c.slug, c.id]),
    );
    inserted["services"] = (
      await tx
        .insert(services)
        .values(
          catalog.services.map((s) => ({
            slug: s.slug,
            categoryId: lookup(categoryIds, s.categorySlug, "service category"),
            name: s.name,
            description: s.description,
            role: s.role,
            exclusiveGroup: s.exclusiveGroup,
            requiresCoveredGarageOnSite: s.requiresCoveredGarageOnSite,
            sortOrder: s.sortOrder,
          })),
        )
        .onConflictDoNothing({ target: services.slug })
        .returning({ id: services.id })
    ).length;

    const serviceIds = new Map(
      (await tx.select({ id: services.id, slug: services.slug }).from(services)).map((s) => [
        s.slug,
        s.id,
      ]),
    );
    const vehicleIds = new Map(
      (
        await tx
          .select({ id: vehicleCategories.id, slug: vehicleCategories.slug })
          .from(vehicleCategories)
      ).map((v) => [v.slug, v.id]),
    );
    inserted["service_offers"] = (
      await tx
        .insert(serviceOffers)
        .values(
          catalog.offers.map((o) => ({
            serviceId: lookup(serviceIds, o.service, "service"),
            vehicleCategoryId: lookup(vehicleIds, o.vehicle, "vehicle"),
            location: o.location,
            available: o.available,
            priceKind: o.priceKind,
            amountCents: o.amountCents,
          })),
        )
        .onConflictDoNothing({
          target: [
            serviceOffers.serviceId,
            serviceOffers.vehicleCategoryId,
            serviceOffers.location,
          ],
        })
        .returning({ id: serviceOffers.id })
    ).length;

    inserted["travel_zones"] = (
      await tx
        .insert(travelZones)
        .values(catalog.zones.map((z) => ({ ...z })))
        .onConflictDoNothing({ target: travelZones.slug })
        .returning({ id: travelZones.id })
    ).length;

    const zoneIds = new Map(
      (await tx.select({ id: travelZones.id, slug: travelZones.slug }).from(travelZones)).map(
        (z) => [z.slug, z.id],
      ),
    );
    inserted["postcode_zone_rules"] = (
      await tx
        .insert(postcodeZoneRules)
        .values(
          catalog.zoneRules.map((r) => ({
            zoneId: lookup(zoneIds, r.zone, "zone"),
            postcodeFrom: r.postcodeFrom,
            postcodeTo: r.postcodeTo,
            priority: r.priority,
            note: r.note,
          })),
        )
        .onConflictDoNothing({
          target: [
            postcodeZoneRules.postcodeFrom,
            postcodeZoneRules.postcodeTo,
            postcodeZoneRules.priority,
          ],
        })
        .returning({ id: postcodeZoneRules.id })
    ).length;

    inserted["business_settings"] = (
      await tx
        .insert(businessSettings)
        .values({
          id: 1,
          onSiteMinimumCents: catalog.onSiteMinimumCents,
          maxPreferenceDaysAhead: MAX_PREFERENCE_DAYS_AHEAD,
          timezone: "Europe/Brussels",
          phone: business.phone.e164,
          whatsapp: business.whatsapp.e164,
          email: business.email,
          street: business.street,
          postcode: business.postcode,
          city: business.city,
          vatNumber: business.vat,
        })
        .onConflictDoNothing({ target: businessSettings.id })
        .returning({ id: businessSettings.id })
    ).length;

    const hours = publishedOpeningHours.flatMap((row) =>
      row.days.map((day) => ({
        weekday: lookup(new Map(Object.entries(isoWeekdays)), day, "weekday"),
        opensAt: row.opens,
        closesAt: row.closes,
        closed: false,
      })),
    );
    inserted["opening_hours"] = (
      await tx
        .insert(openingHours)
        .values(hours)
        .onConflictDoNothing({ target: openingHours.weekday })
        .returning({ weekday: openingHours.weekday })
    ).length;

    const [{ count } = { count: 0 }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(serviceOffers);
    return { inserted, totalOffers: count };
  });
}

function lookup<K, V>(map: Map<K, V>, key: K, label: string): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Seed: unknown ${label} ${String(key)}`);
  return value;
}
