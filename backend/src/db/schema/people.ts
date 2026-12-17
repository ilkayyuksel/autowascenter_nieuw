import { sql } from "drizzle-orm";
import { boolean, check, index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { app, staffRole, timestamps, version } from "./common.ts";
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
    index("customers_email_idx").on(t.email),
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
