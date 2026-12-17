import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { app, enquiryStatus, enquiryType, timestamps, version } from "./common.ts";
import { customers, staffMembers } from "./people.ts";
import { services } from "./catalog.ts";

/** One inbox for contact, business quote and gift card enquiries. */
export const enquiries = app.table(
  "enquiries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull().unique(),
    type: enquiryType("type").notNull(),
    status: enquiryStatus("status").notNull().default("new"),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    subject: text("subject").notNull(),
    message: text("message"),
    /** Type-specific fields, validated with Zod in the API. */
    details: jsonb("details").notNull().default({}),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    handledBy: uuid("handled_by").references(() => staffMembers.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    check("enquiries_reference_format", sql`${t.reference} ~ '^AV-[0-9]{4}-[0-9]{5,}$'`),
    check("enquiries_message_length", sql`char_length(${t.message}) <= 2000`),
    check("enquiries_details_object", sql`jsonb_typeof(${t.details}) = 'object'`),
    index("enquiries_status_created_idx").on(t.status, t.createdAt.desc()),
  ],
);

/** Promotions are stored but never applied automatically to a price (B9). */
export const promotions = app.table(
  "promotions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    discountPercent: smallint("discount_percent").notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    active: boolean("active").notNull().default(false),
    /** Lowest price of the previous 30 days (price indication rules), in cents incl. VAT. */
    referencePriceCents: integer("reference_price_cents").notNull(),
    createdBy: uuid("created_by").references(() => staffMembers.id, { onDelete: "set null" }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    check("promotions_discount_range", sql`${t.discountPercent} BETWEEN 1 AND 100`),
    check("promotions_dates_ordered", sql`${t.startsOn} <= ${t.endsOn}`),
    check("promotions_reference_price_nonnegative", sql`${t.referencePriceCents} >= 0`),
  ],
);

export const promotionServices = app.table(
  "promotion_services",
  {
    promotionId: uuid("promotion_id")
      .notNull()
      .references(() => promotions.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.promotionId, t.serviceId] })],
);

export const galleryItems = app.table(
  "gallery_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    category: text("category").notNull(),
    /** "atmosphere" = mood image, "result" = real customer result. */
    kind: text("kind").notNull(),
    imagePath: text("image_path").notNull(),
    afterImagePath: text("after_image_path"),
    alt: text("alt").notNull(),
    resultConsent: boolean("result_consent").notNull().default(false),
    published: boolean("published").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps(),
    /** F3.2: optimistic locking for the admin API. */
    version: version(),
  },
  (t) => [
    check("gallery_items_category", sql`${t.category} IN ('carwash', 'detailing')`),
    check("gallery_items_kind", sql`${t.kind} IN ('atmosphere', 'result')`),
    check(
      "gallery_items_after_image_only_result",
      sql`${t.kind} = 'result' OR ${t.afterImagePath} IS NULL`,
    ),
    check("gallery_items_result_consent", sql`${t.kind} <> 'result' OR ${t.resultConsent}`),
  ],
);

/** Append-only audit trail of admin changes, without customer personal data. */
export const auditLog = app.table(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    staffMemberId: uuid("staff_member_id").references(() => staffMembers.id, {
      onDelete: "restrict",
    }),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("audit_log_action", sql`${t.action} IN ('create', 'update', 'delete', 'transition')`),
    index("audit_log_entity_idx").on(t.entity, t.entityId, t.createdAt),
  ],
);
