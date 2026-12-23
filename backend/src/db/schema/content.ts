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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  app,
  enquiryStatus,
  enquiryType,
  mediaAssetStatus,
  mediaVariant,
  timestamps,
  version,
} from "./common.ts";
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
    /** A built-in image under /media/ (website build); null when `image_asset_id` is set. */
    imagePath: text("image_path"),
    /** F4.11: an uploaded image; exactly one of `image_path` and `image_asset_id` is set. */
    imageAssetId: uuid("image_asset_id").references(() => mediaAssets.id, {
      onDelete: "restrict",
    }),
    /** F4.11: optional public description. */
    description: text("description"),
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
    check("gallery_items_one_image", sql`(${t.imagePath} IS NULL) <> (${t.imageAssetId} IS NULL)`),
    check(
      "gallery_items_description_length",
      sql`${t.description} IS NULL OR char_length(${t.description}) <= 500`,
    ),
    index("gallery_items_image_asset_idx").on(t.imageAssetId),
    index("gallery_items_published_order_idx").on(t.published, t.sortOrder),
  ],
);

/**
 * F4.11: an image uploaded through the admin API. The files live in the media volume under
 * `<storage_key>/<variant>.webp`; the key is a server-generated UUID, never a client file name or
 * path. Only the re-encoded WebP variants are stored, never the original upload.
 */
export const mediaAssets = app.table(
  "media_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storageKey: uuid("storage_key").notNull().unique(),
    /** SHA-256 of the uploaded bytes: the same file is stored once. */
    sha256: text("sha256").notNull(),
    /** What the upload really was, from its signature and the decoder. */
    sourceFormat: text("source_format").notNull(),
    sourceBytes: integer("source_bytes").notNull(),
    /** MIME type of every stored variant. */
    mimeType: text("mime_type").notNull().default("image/webp"),
    /** Dimensions after applying the EXIF orientation, before resizing. */
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    status: mediaAssetStatus("status").notNull().default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => staffMembers.id, { onDelete: "restrict" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("media_assets_sha256_unique").on(t.sha256),
    index("media_assets_status_idx").on(t.status, t.archivedAt),
    check("media_assets_sha256_format", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("media_assets_source_format", sql`${t.sourceFormat} IN ('jpeg', 'png', 'webp')`),
    check("media_assets_mime", sql`${t.mimeType} = 'image/webp'`),
    check("media_assets_source_bytes", sql`${t.sourceBytes} > 0`),
    check("media_assets_dimensions", sql`${t.width} > 0 AND ${t.height} > 0`),
    check("media_assets_archived", sql`(${t.status} = 'archived') = (${t.archivedAt} IS NOT NULL)`),
  ],
);

/** F4.11: the stored WebP files of one asset. */
export const mediaAssetVariants = app.table(
  "media_asset_variants",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    variant: mediaVariant("variant").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.assetId, t.variant] }),
    check("media_asset_variants_size", sql`${t.width} > 0 AND ${t.height} > 0 AND ${t.bytes} > 0`),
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
