import { sql } from "drizzle-orm";
import { boolean, check, index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { app, staffRole, timestamps, version } from "./common.ts";
import { vehicleCategories } from "./catalog.ts";

/**
 * Business data of a customer. Clerk is the identity; `clerk_user_id` is set only after a verified
 * sign-in, never by matching an e-mail address (no automatic account merge).
 */
export const customers = app.table(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clerkUserId: text("clerk_user_id").unique(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    email: text("email").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    phone: text("phone").notNull(),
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
