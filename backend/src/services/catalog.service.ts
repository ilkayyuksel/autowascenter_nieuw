/**
 * Public, read-only views on the catalogue. Everything comes from PostgreSQL (the live
 * catalogue the owner manages); the rules themselves are only described here, they are
 * implemented in packages/domain.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { resolveZone } from "../../../packages/domain/src/index.ts";
import type { Executor } from "../db/client.ts";
import {
  blockedPeriods,
  businessSettings,
  detailingWorkHours,
  openingHours,
  postcodeZoneRules,
  serviceCategories,
  serviceOffers,
  services,
  travelZones,
  vehicleCategories,
} from "../db/schema/index.ts";
import { loadCatalog } from "../repositories/catalog.ts";
import { localDate } from "../repositories/booking-requests.ts";

/** Last change of anything that influences prices or the wizard; changes whenever the admin edits. */
export async function catalogVersion(db: Executor): Promise<string> {
  const result = await db.execute<{ version: Date | string | null }>(sql`
    SELECT greatest(
      (SELECT max(updated_at) FROM app.vehicle_categories),
      (SELECT max(updated_at) FROM app.service_categories),
      (SELECT max(updated_at) FROM app.services),
      (SELECT max(updated_at) FROM app.service_offers),
      (SELECT max(updated_at) FROM app.travel_zones),
      (SELECT max(updated_at) FROM app.postcode_zone_rules),
      (SELECT max(updated_at) FROM app.business_settings),
      (SELECT max(updated_at) FROM app.service_durations)
    ) AS version`);
  const value = result.rows[0]?.version;
  return value ? new Date(value).toISOString() : new Date(0).toISOString();
}

export async function settings(db: Executor) {
  const [row] = await db.select().from(businessSettings).where(eq(businessSettings.id, 1));
  if (!row) throw new Error("business_settings is empty: run the catalogue seed first");
  return row;
}

export async function listVehicleCategories(db: Executor) {
  return db
    .select({
      slug: vehicleCategories.slug,
      name: vehicleCategories.name,
      description: vehicleCategories.description,
      examples: vehicleCategories.examples,
    })
    .from(vehicleCategories)
    .where(eq(vehicleCategories.active, true))
    .orderBy(asc(vehicleCategories.sortOrder));
}

export async function listServiceCategories(db: Executor) {
  return db
    .select({
      slug: serviceCategories.slug,
      name: serviceCategories.name,
      description: serviceCategories.description,
    })
    .from(serviceCategories)
    .where(eq(serviceCategories.active, true))
    .orderBy(asc(serviceCategories.sortOrder));
}

/** Visible, active services; `bookable: false` services are shown but cannot be requested. */
export async function listServices(db: Executor, category?: string) {
  return db
    .select({
      slug: services.slug,
      name: services.name,
      description: services.description,
      category: serviceCategories.slug,
      role: services.role,
      exclusiveGroup: services.exclusiveGroup,
      requiresCoveredGarageOnSite: services.requiresCoveredGarageOnSite,
      bookable: services.bookable,
    })
    .from(services)
    .innerJoin(serviceCategories, eq(services.categoryId, serviceCategories.id))
    .where(
      and(
        eq(services.active, true),
        eq(services.visible, true),
        eq(serviceCategories.active, true),
        category ? eq(serviceCategories.slug, category) : undefined,
      ),
    )
    .orderBy(asc(services.sortOrder));
}

/** Price matrix of visible services and active vehicle categories, in cents incl. VAT. */
export async function listPrices(
  db: Executor,
  filter: { vehicle?: string | undefined; location?: string | undefined },
) {
  return db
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
    .innerJoin(vehicleCategories, eq(serviceOffers.vehicleCategoryId, vehicleCategories.id))
    .where(
      and(
        eq(services.active, true),
        eq(services.visible, true),
        eq(vehicleCategories.active, true),
        filter.vehicle ? eq(vehicleCategories.slug, filter.vehicle) : undefined,
        filter.location === "detailcenter" || filter.location === "on_site"
          ? eq(serviceOffers.location, filter.location)
          : undefined,
      ),
    )
    .orderBy(
      asc(services.sortOrder),
      asc(vehicleCategories.sortOrder),
      asc(serviceOffers.location),
    );
}

export async function listTravelZones(db: Executor) {
  return db
    .select({ slug: travelZones.slug, name: travelZones.name, feeCents: travelZones.feeCents })
    .from(travelZones)
    .where(eq(travelZones.active, true))
    .orderBy(asc(travelZones.sortOrder));
}

/**
 * The combination rules as data, derived from the service flags. They describe what
 * packages/domain enforces (rules.ts); the API and the wizard never re-implement them.
 */
export async function combinationRules(db: Executor) {
  const list = (await listServices(db)).filter((s) => s.bookable);
  const groups = new Map<string, string[]>();
  for (const s of list)
    if (s.exclusiveGroup)
      groups.set(s.exclusiveGroup, [...(groups.get(s.exclusiveGroup) ?? []), s.slug]);
  const { onSiteMinimumCents } = await settings(db);
  return {
    exclusiveGroups: [...groups].map(([group, members]) => ({
      group,
      services: members,
      rule: "Maximaal één dienst uit deze groep per aanvraag.",
    })),
    extrasRequireMainServiceOnSite: {
      services: list.filter((s) => s.role === "extra").map((s) => s.slug),
      rule: "Op locatie alleen samen met minstens één hoofdbehandeling.",
    },
    coveredGarageRequiredOnSite: {
      services: list.filter((s) => s.requiresCoveredGarageOnSite).map((s) => s.slug),
      rule: "Op locatie alleen in een overdekte, stofvrije garage.",
    },
    onSiteMinimum: {
      minimumCents: onSiteMinimumCents,
      includesTravelFee: false,
      rule: "Minimumbedrag aan diensten op locatie, exclusief verplaatsing. Niet van toepassing bij prijzen op aanvraag.",
    },
    notOffered:
      "Een combinatie zonder prijsrij of met available = false wordt niet aangeboden (nooit € 0).",
  };
}

export async function locations(db: Executor) {
  const s = await settings(db);
  return [
    {
      type: "detailcenter" as const,
      label: "Detailcenter",
      address: { street: s.street, postcode: s.postcode, city: s.city },
      travelFeeCents: 0,
      minimumCents: null,
    },
    {
      type: "on_site" as const,
      label: "Op locatie",
      address: null,
      requiresPostcode: true,
      minimumCents: s.onSiteMinimumCents,
      minimumIncludesTravelFee: false,
    },
  ];
}

/**
 * Active postcode rules of active zones, for the website's own zone indication (F4.7). The
 * website runs the same `resolveZone` from packages/domain on exactly these rules. The internal
 * `note` is not published: only zone, range and priority.
 */
export async function listPublicZoneRules(db: Executor) {
  return db
    .select({
      zone: travelZones.slug,
      postcodeFrom: postcodeZoneRules.postcodeFrom,
      postcodeTo: postcodeZoneRules.postcodeTo,
      priority: postcodeZoneRules.priority,
    })
    .from(postcodeZoneRules)
    .innerJoin(travelZones, eq(postcodeZoneRules.zoneId, travelZones.id))
    .where(and(eq(postcodeZoneRules.active, true), eq(travelZones.active, true)))
    .orderBy(
      asc(postcodeZoneRules.priority),
      asc(postcodeZoneRules.postcodeFrom),
      asc(postcodeZoneRules.postcodeTo),
    );
}

/**
 * Public business details (F4.7), from `business_settings` through an explicit allowlist. Never
 * ids, versions, `updated_by`, internal limits or anything from the environment (SMTP, database).
 */
export async function publicBusiness(db: Executor) {
  const s = await settings(db);
  return {
    phone: s.phone,
    whatsapp: s.whatsapp,
    email: s.email,
    address: { street: s.street, postcode: s.postcode, city: s.city },
    vatNumber: s.vatNumber,
    timezone: s.timezone,
  };
}

/** Zone for a postcode, using the active rules and zones (the only zone calculation). */
export async function lookupPostcode(db: Executor, postcode: string) {
  const catalog = await loadCatalog(db);
  const zone = resolveZone(catalog, postcode);
  return {
    postcode,
    zone: zone ? { slug: zone.slug, name: zone.name, feeCents: zone.feeCents } : null,
    inServiceArea: zone !== null,
    locations: {
      detailcenter: { available: true, travelFeeCents: 0 },
      onSite: { available: zone !== null, travelFeeCents: zone?.feeCents ?? null },
    },
  };
}

const weekdayNames = [
  "",
  "maandag",
  "dinsdag",
  "woensdag",
  "donderdag",
  "vrijdag",
  "zaterdag",
  "zondag",
];
const hhmm = (value: string | null) => (value ? value.slice(0, 5) : null);

/** Public opening hours, the separate detailing work hours, and future closed days (no reasons). */
export async function publicOpeningHours(db: Executor, now = new Date()) {
  const s = await settings(db);
  const today = localDate(now, s.timezone);
  const weekly = await db.select().from(openingHours).orderBy(asc(openingHours.weekday));
  const detailing = await db
    .select()
    .from(detailingWorkHours)
    .orderBy(asc(detailingWorkHours.weekday));
  const closed = await db
    .select({ startsOn: blockedPeriods.startsOn, endsOn: blockedPeriods.endsOn })
    .from(blockedPeriods)
    .where(
      and(
        gte(blockedPeriods.endsOn, today),
        or(isNull(blockedPeriods.startTime), isNull(blockedPeriods.endTime)),
      ),
    )
    .orderBy(asc(blockedPeriods.startsOn));
  const day = (row: {
    weekday: number;
    closed: boolean;
    opensAt: string | null;
    closesAt: string | null;
  }) => ({
    weekday: row.weekday,
    day: weekdayNames[row.weekday],
    closed: row.closed,
    opensAt: row.closed ? null : hhmm(row.opensAt),
    closesAt: row.closed ? null : hhmm(row.closesAt),
  });
  return {
    timezone: s.timezone,
    weekly: weekly.map(day),
    /** Empty until the owner sets them; a weekday without a row is not restricted. */
    detailingWorkHours: detailing.map(day),
    closedDays: closed,
  };
}

/** Everything the booking wizard needs in one response. */
export async function fullCatalog(db: Executor) {
  const s = await settings(db);
  const [version, vehicles, categories, serviceList, prices, zones, zoneRules, rules] = [
    await catalogVersion(db),
    await listVehicleCategories(db),
    await listServiceCategories(db),
    await listServices(db),
    await listPrices(db, {}),
    await listTravelZones(db),
    await listPublicZoneRules(db),
    await combinationRules(db),
  ];
  const content = {
    catalogVersion: version,
    vatIncluded: true,
    vehicleCategories: vehicles,
    serviceCategories: categories,
    services: serviceList,
    prices,
    travelZones: zones,
    zoneRules,
    combinationRules: rules,
    onSiteMinimumCents: s.onSiteMinimumCents,
    maxPreferenceDaysAhead: s.maxPreferenceDaysAhead,
    timezone: s.timezone,
  };
  // Content hash: changes with every visible change, also a deleted rule (F4.7). `catalogVersion`
  // (last updated_at) stays for compatibility but does not see deletions.
  return { ...content, revision: etagOf(content).slice(3, -1) };
}

/** Weak ETag of a response body, for conditional GET requests. */
export function etagOf(body: unknown): string {
  return `W/"${createHash("sha256").update(JSON.stringify(body)).digest("base64url").slice(0, 27)}"`;
}
