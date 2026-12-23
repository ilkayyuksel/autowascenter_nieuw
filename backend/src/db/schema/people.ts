import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accountType, addressKind, app, staffRole, timestamps, version } from "./common.ts";
import { vehicleCategories } from "./catalog.ts";

/**
 * Business data of a customer. Clerk is the identity; `clerk_user_id` is set only from a verified
 * session token. An existing record without a Clerk user is linked only when the Clerk user's
 * primary e-mail address is verified and exactly one unlinked record has that address (F3.1,
 * services/customer-account.service.ts); never by name or phone. Names and phone are optional: a
 * Clerk account need not have them, and nothing is invented. They stay separate from the identity
 * columns so a later privacy request can anonymise them without touching history.
 */
export const customers = app.table(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clerkUserId: text("clerk_user_id").unique(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    phone: text("phone"),
    /** F4.10: chosen during onboarding; null until then. */
    accountType: accountType("account_type"),
    /**
     * F4.10: set once by POST /me/onboarding when names, gsm and account type (and, for a business,
     * the company name) are present. A record without it is not a completed registration.
     */
    onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    check("customers_first_name_length", sql`char_length(${t.firstName}) BETWEEN 1 AND 60`),
    check("customers_last_name_length", sql`char_length(${t.lastName}) BETWEEN 1 AND 80`),
    check(
      "customers_email_normalized",
      sql`${t.email} = lower(btrim(${t.email})) AND char_length(${t.email}) BETWEEN 3 AND 254`,
    ),
    check("customers_phone_length", sql`char_length(${t.phone}) <= 30`),
    check(
      "customers_onboarding_complete",
      sql`${t.onboardingCompletedAt} IS NULL OR (${t.accountType} IS NOT NULL AND ${t.firstName} IS NOT NULL AND ${t.lastName} IS NOT NULL AND ${t.phone} IS NOT NULL)`,
    ),
    index("customers_email_idx").on(t.email),
  ],
);

/**
 * F4.10: company details of a customer (1:1). Kept when the account switches back to individual:
 * `customers.account_type` decides whether they are active, so nothing is lost and a switch back
 * restores them. Booking requests keep their own snapshot (booking_requests.company_name, …).
 */
export const customerCompanies = app.table(
  "customer_companies",
  {
    customerId: uuid("customer_id")
      .primaryKey()
      .references(() => customers.id, { onDelete: "cascade" }),
    companyName: text("company_name").notNull(),
    /** Normalised: "BE" + 10 digits for Belgium, other EU numbers on format only (no VIES). */
    vatNumber: text("vat_number"),
    /** Belgian enterprise number (KBO), 10 digits, when given separately. */
    enterpriseNumber: text("enterprise_number"),
    /** Invoice e-mail when it differs from the primary (Clerk) address. */
    billingEmail: text("billing_email"),
    ...timestamps(),
  },
  (t) => [
    check("customer_companies_name_length", sql`char_length(${t.companyName}) BETWEEN 1 AND 120`),
    check(
      "customer_companies_vat_format",
      sql`${t.vatNumber} ~ '^(BE[01][0-9]{9}|[A-Z]{2}[0-9A-Z]{2,12})$'`,
    ),
    check("customer_companies_enterprise_format", sql`${t.enterpriseNumber} ~ '^[01][0-9]{9}$'`),
    check(
      "customer_companies_billing_email_normalized",
      sql`${t.billingEmail} = lower(btrim(${t.billingEmail})) AND char_length(${t.billingEmail}) BETWEEN 3 AND 254`,
    ),
  ],
);

/**
 * F4.10: structured addresses of a customer. Several per kind are possible; at most one default
 * per kind (the main billing address and the standard service address). The address of an
 * on-site request is stored on the request itself and never read from here afterwards.
 */
export const customerAddresses = app.table(
  "customer_addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    kind: addressKind("kind").notNull(),
    isDefault: boolean("is_default").notNull().default(true),
    street: text("street").notNull(),
    houseNumber: text("house_number").notNull(),
    box: text("box"),
    postcode: text("postcode").notNull(),
    city: text("city").notNull(),
    /** ISO 3166-1 alpha-2; the countries the website accepts (src/lib/demo-validation.ts). */
    country: char("country", { length: 2 }).notNull().default("BE"),
    ...timestamps(),
  },
  (t) => [
    check("customer_addresses_street_length", sql`char_length(${t.street}) BETWEEN 1 AND 120`),
    check(
      "customer_addresses_house_number_length",
      sql`char_length(${t.houseNumber}) BETWEEN 1 AND 10`,
    ),
    check("customer_addresses_box_length", sql`char_length(${t.box}) BETWEEN 1 AND 10`),
    check("customer_addresses_city_length", sql`char_length(${t.city}) BETWEEN 1 AND 80`),
    check("customer_addresses_country", sql`${t.country} IN ('BE', 'NL', 'LU', 'FR', 'DE')`),
    check(
      "customer_addresses_postcode_format",
      sql`(${t.country} = 'BE' AND ${t.postcode} ~ '^[1-9][0-9]{3}$') OR (${t.country} = 'LU' AND ${t.postcode} ~ '^[0-9]{4}$') OR (${t.country} = 'NL' AND ${t.postcode} ~ '^[1-9][0-9]{3} [A-Z]{2}$') OR (${t.country} IN ('FR', 'DE') AND ${t.postcode} ~ '^[0-9]{5}$')`,
    ),
    index("customer_addresses_customer_idx").on(t.customerId),
    uniqueIndex("customer_addresses_one_default")
      .on(t.customerId, t.kind)
      .where(sql`${t.isDefault}`),
  ],
);

export const customerVehicles = app.table(
  "customer_vehicles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    vehicleCategoryId: uuid("vehicle_category_id")
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: "restrict" }),
    makeModel: text("make_model"),
    label: text("label"),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("customer_vehicles_make_model_length", sql`char_length(${t.makeModel}) <= 100`),
    check("customer_vehicles_label_length", sql`char_length(${t.label}) <= 60`),
    index("customer_vehicles_customer_idx").on(t.customerId),
  ],
);

/** The authoritative list of administrators; a deactivated member has no access. */
export const staffMembers = app.table("staff_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  clerkUserId: text("clerk_user_id").notNull().unique(),
  displayName: text("display_name").notNull(),
  role: staffRole("role").notNull(),
  active: boolean("active").notNull().default(true),
  ...timestamps(),
  version: version(),
});
