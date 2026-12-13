import { sql } from "drizzle-orm";
import { boolean, check, index, integer, text, unique, uuid } from "drizzle-orm/pg-core";
import { app, locationType, priceKind, serviceRole, timestamps, version } from "./common.ts";
import { staffMembers } from "./people.ts";

export const vehicleCategories = app.table("vehicle_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  examples: text("examples").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  ...timestamps(),
  version: version(),
});

export const serviceCategories = app.table("service_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  ...timestamps(),
  version: version(),
});

/** Detailing services. Carwash formulas are not bookable and stay out of this table (B10). */
export const services = app.table(
  "services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => serviceCategories.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    role: serviceRole("role").notNull(),
    /** Services sharing a group exclude each other in one request ("polish"). */
    exclusiveGroup: text("exclusive_group"),
    requiresCoveredGarageOnSite: boolean("requires_covered_garage_on_site")
      .notNull()
      .default(false),
    bookable: boolean("bookable").notNull().default(true),
    visible: boolean("visible").notNull().default(true),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    imagePath: text("image_path"),
    ...timestamps(),
    version: version(),
  },
  (t) => [index("services_category_idx").on(t.categoryId)],
);

/**
 * Offer and price per service × vehicle category × location: the full price matrix. A missing row
 * means "not offered", never €0. Amounts are integer cents including VAT.
 */
export const serviceOffers = app.table(
  "service_offers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    vehicleCategoryId: uuid("vehicle_category_id")
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: "cascade" }),
    location: locationType("location").notNull(),
    available: boolean("available").notNull().default(true),
    priceKind: priceKind("price_kind").notNull(),
    amountCents: integer("amount_cents"),
    updatedBy: uuid("updated_by").references(() => staffMembers.id, { onDelete: "set null" }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    unique("service_offers_service_vehicle_location_unique").on(
      t.serviceId,
      t.vehicleCategoryId,
      t.location,
    ),
    check(
      "service_offers_amount_matches_kind",
      sql`(${t.priceKind} = 'on_request') = (${t.amountCents} IS NULL)`,
    ),
    check("service_offers_amount_nonnegative", sql`${t.amountCents} >= 0`),
    index("service_offers_vehicle_idx").on(t.vehicleCategoryId),
  ],
);

/**
 * Durations set by the owner. A row exists only when configured: no seed, no default. NULL vehicle
 * or location means "all"; precedence is implemented in packages/domain (resolveDuration).
 */
export const serviceDurations = app.table(
  "service_durations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    vehicleCategoryId: uuid("vehicle_category_id").references(() => vehicleCategories.id, {
      onDelete: "cascade",
    }),
    location: locationType("location"),
    durationMinutes: integer("duration_minutes").notNull(),
    updatedBy: uuid("updated_by").references(() => staffMembers.id, { onDelete: "set null" }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    unique("service_durations_scope_unique")
      .on(t.serviceId, t.vehicleCategoryId, t.location)
      .nullsNotDistinct(),
    check("service_durations_minutes_range", sql`${t.durationMinutes} BETWEEN 1 AND 1440`),
  ],
);

export const travelZones = app.table(
  "travel_zones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    feeCents: integer("fee_cents").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
    version: version(),
  },
  (t) => [check("travel_zones_fee_nonnegative", sql`${t.feeCents} >= 0`)],
);

/**
 * Configurable postcode rules: the only source of zone resolution. Lowest priority wins, then the
 * narrowest range. A rule is a business decision, not a distance measurement.
 */
export const postcodeZoneRules = app.table(
  "postcode_zone_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    zoneId: uuid("zone_id")
      .notNull()
      .references(() => travelZones.id, { onDelete: "restrict" }),
    postcodeFrom: integer("postcode_from").notNull(),
    postcodeTo: integer("postcode_to").notNull(),
    priority: integer("priority").notNull(),
    note: text("note").notNull().default(""),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    unique("postcode_zone_rules_range_priority_unique").on(
      t.postcodeFrom,
      t.postcodeTo,
      t.priority,
    ),
    check("postcode_zone_rules_from_range", sql`${t.postcodeFrom} BETWEEN 1000 AND 9999`),
    check("postcode_zone_rules_to_range", sql`${t.postcodeTo} BETWEEN 1000 AND 9999`),
    check("postcode_zone_rules_ordered", sql`${t.postcodeTo} >= ${t.postcodeFrom}`),
    index("postcode_zone_rules_zone_idx").on(t.zoneId),
  ],
);
