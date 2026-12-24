import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  accountType,
  actorType,
  app,
  bookingStatus,
  locationType,
  preferredPeriod,
  priceKind,
  serviceRole,
  timestamps,
  version,
} from "./common.ts";
import { customers, customerVehicles, staffMembers } from "./people.ts";
import { services, travelZones, vehicleCategories } from "./catalog.ts";

/**
 * A booking request with a snapshot of what the customer saw. It becomes a definitive appointment
 * only when staff confirm it with a final price and customer agreement. F4.16: a request submitted
 * with a chosen start time already holds that slot (scheduled_start_at/scheduled_end_at) while it
 * is active; the exclusion constraint of migration 0010 keeps every active slot (requested, under
 * review, accepted, confirmed, completed) free of overlap. Cancelled rows keep their times as
 * history and no longer occupy capacity.
 */
export const bookingRequests = app.table(
  "booking_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull().unique(),
    status: bookingStatus("status").notNull().default("requested"),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
    contactFirstName: text("contact_first_name").notNull(),
    contactLastName: text("contact_last_name").notNull(),
    contactEmail: text("contact_email").notNull(),
    contactPhone: text("contact_phone").notNull(),
    location: locationType("location").notNull(),
    postcode: char("postcode", { length: 4 }),
    street: text("street"),
    city: text("city"),
    travelZoneId: uuid("travel_zone_id").references(() => travelZones.id, { onDelete: "restrict" }),
    travelZoneName: text("travel_zone_name"),
    coveredGarage: boolean("covered_garage"),
    vehicleCategoryId: uuid("vehicle_category_id")
      .notNull()
      .references(() => vehicleCategories.id, { onDelete: "restrict" }),
    vehicleCategoryName: text("vehicle_category_name").notNull(),
    customerVehicleId: uuid("customer_vehicle_id").references(() => customerVehicles.id, {
      onDelete: "set null",
    }),
    vehicleMakeModel: text("vehicle_make_model"),
    /**
     * F4.10 snapshot of the customer profile at submission (null for guests and for fields the
     * profile did not hold). Later profile changes never touch it (trigger in 0008).
     */
    customerAccountType: accountType("customer_account_type"),
    companyName: text("company_name"),
    vatNumber: text("vat_number"),
    enterpriseNumber: text("enterprise_number"),
    billingEmail: text("billing_email"),
    billingStreet: text("billing_street"),
    billingHouseNumber: text("billing_house_number"),
    billingBox: text("billing_box"),
    billingPostcode: text("billing_postcode"),
    billingCity: text("billing_city"),
    billingCountry: char("billing_country", { length: 2 }),
    preferredDate: date("preferred_date", { mode: "string" }).notNull(),
    alternativeDate: date("alternative_date", { mode: "string" }),
    preferredPeriod: preferredPeriod("preferred_period").notNull(),
    notes: text("notes"),
    servicesSubtotalCents: integer("services_subtotal_cents").notNull(),
    travelFeeCents: integer("travel_fee_cents").notNull().default(0),
    onSiteMinimumCents: integer("on_site_minimum_cents"),
    priceKind: priceKind("price_kind").notNull(),
    totalCents: integer("total_cents"),
    /** Concrete price set by staff; required (with customer agreement) before confirmation. */
    finalPriceCents: integer("final_price_cents"),
    /** When staff last set the final price (F2.4). */
    finalPriceSetAt: timestamp("final_price_set_at", { withTimezone: true }),
    /**
     * Catalogue price of this request when the final price was set (domain `PriceBasis`). Before
     * confirmation the server recalculates it; a difference blocks confirmation (F2.4).
     */
    finalPriceBasis: jsonb("final_price_basis"),
    /** When the customer agreed to the final price. */
    customerAgreedAt: timestamp("customer_agreed_at", { withTimezone: true }),
    /** The amount the customer agreed to; must equal the final price (F2.4). */
    customerAgreedPriceCents: integer("customer_agreed_price_cents"),
    totalDurationMinutes: integer("total_duration_minutes"),
    scheduledStartAt: timestamp("scheduled_start_at", { withTimezone: true }),
    scheduledEndAt: timestamp("scheduled_end_at", { withTimezone: true }),
    adminNotes: text("admin_notes"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByActor: actorType("cancelled_by_actor"),
    cancellationReason: text("cancellation_reason"),
    idempotencyKey: uuid("idempotency_key").unique(),
    requestFingerprint: text("request_fingerprint").notNull(),
    source: text("source").notNull().default("web"),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    check("booking_requests_reference_format", sql`${t.reference} ~ '^AW-[0-9]{4}-[0-9]{5,}$'`),
    check(
      "booking_requests_company_snapshot",
      sql`(${t.companyName} IS NULL OR ${t.customerAccountType} = 'business') AND (${t.vatNumber} IS NULL AND ${t.enterpriseNumber} IS NULL AND ${t.billingEmail} IS NULL OR ${t.companyName} IS NOT NULL)`,
    ),
    check(
      "booking_requests_billing_snapshot",
      sql`(${t.billingStreet} IS NULL) = (${t.billingHouseNumber} IS NULL) AND (${t.billingStreet} IS NULL) = (${t.billingPostcode} IS NULL) AND (${t.billingStreet} IS NULL) = (${t.billingCity} IS NULL) AND (${t.billingStreet} IS NULL) = (${t.billingCountry} IS NULL) AND (${t.billingBox} IS NULL OR ${t.billingStreet} IS NOT NULL)`,
    ),
    check(
      "booking_requests_on_site_address",
      sql`${t.location} <> 'on_site' OR (${t.postcode} ~ '^[0-9]{4}$' AND ${t.travelZoneId} IS NOT NULL AND ${t.travelZoneName} IS NOT NULL AND ${t.onSiteMinimumCents} IS NOT NULL)`,
    ),
    check(
      "booking_requests_detailcenter_no_travel",
      sql`${t.location} = 'on_site' OR ${t.travelFeeCents} = 0`,
    ),
    check(
      "booking_requests_amounts_nonnegative",
      sql`${t.servicesSubtotalCents} >= 0 AND ${t.travelFeeCents} >= 0 AND (${t.finalPriceCents} IS NULL OR ${t.finalPriceCents} >= 0) AND (${t.onSiteMinimumCents} IS NULL OR ${t.onSiteMinimumCents} >= 0)`,
    ),
    check(
      "booking_requests_total_matches_kind",
      sql`(${t.priceKind} = 'on_request') = (${t.totalCents} IS NULL)`,
    ),
    check("booking_requests_total_duration_positive", sql`${t.totalDurationMinutes} > 0`),
    check(
      "booking_requests_alternative_date_differs",
      sql`${t.alternativeDate} IS NULL OR ${t.alternativeDate} <> ${t.preferredDate}`,
    ),
    check("booking_requests_notes_length", sql`char_length(${t.notes}) <= 1000`),
    check("booking_requests_make_model_length", sql`char_length(${t.vehicleMakeModel}) <= 100`),
    check(
      "booking_requests_schedule_pair",
      sql`(${t.scheduledStartAt} IS NULL) = (${t.scheduledEndAt} IS NULL) AND (${t.scheduledEndAt} IS NULL OR ${t.scheduledEndAt} > ${t.scheduledStartAt})`,
    ),
    check(
      "booking_requests_confirmed_complete",
      sql`${t.status} NOT IN ('confirmed', 'completed') OR (${t.scheduledStartAt} IS NOT NULL AND ${t.totalDurationMinutes} IS NOT NULL AND ${t.finalPriceCents} IS NOT NULL AND ${t.customerAgreedAt} IS NOT NULL)`,
    ),
    check(
      "booking_requests_final_price_set_at",
      sql`(${t.finalPriceCents} IS NULL) = (${t.finalPriceSetAt} IS NULL)`,
    ),
    check(
      "booking_requests_agreement_matches_final_price",
      sql`(${t.customerAgreedAt} IS NULL) = (${t.customerAgreedPriceCents} IS NULL) AND (${t.customerAgreedPriceCents} IS NULL OR ${t.customerAgreedPriceCents} = ${t.finalPriceCents})`,
    ),
    check(
      "booking_requests_cancelled_at",
      sql`${t.status} <> 'cancelled' OR ${t.cancelledAt} IS NOT NULL`,
    ),
    index("booking_requests_status_created_idx").on(t.status, t.createdAt.desc()),
    index("booking_requests_customer_created_idx").on(t.customerId, t.createdAt.desc()),
    index("booking_requests_preferred_date_idx").on(t.preferredDate),
    index("booking_requests_contact_email_idx").on(sql`lower(${t.contactEmail})`),
    index("booking_requests_scheduled_start_idx")
      .on(t.scheduledStartAt)
      .where(sql`${t.scheduledStartAt} IS NOT NULL`),
  ],
);

/** Snapshot of each selected service: name, role, price and resolved duration at submission. */
export const bookingRequestItems = app.table(
  "booking_request_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingRequestId: uuid("booking_request_id")
      .notNull()
      .references(() => bookingRequests.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "restrict" }),
    serviceSlug: text("service_slug").notNull(),
    serviceName: text("service_name").notNull(),
    role: serviceRole("role").notNull(),
    priceKind: priceKind("price_kind").notNull(),
    amountCents: integer("amount_cents"),
    /** Resolved duration at submission; NULL = not configured. */
    durationMinutes: integer("duration_minutes"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("booking_request_items_request_service_unique").on(t.bookingRequestId, t.serviceId),
    check(
      "booking_request_items_amount_matches_kind",
      sql`(${t.priceKind} = 'on_request') = (${t.amountCents} IS NULL)`,
    ),
    check("booking_request_items_amount_nonnegative", sql`${t.amountCents} >= 0`),
    check("booking_request_items_duration_range", sql`${t.durationMinutes} BETWEEN 1 AND 1440`),
  ],
);

/** Complete status history; every transition inserts a row in the same transaction. */
export const bookingStatusEvents = app.table(
  "booking_status_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingRequestId: uuid("booking_request_id")
      .notNull()
      .references(() => bookingRequests.id, { onDelete: "cascade" }),
    fromStatus: bookingStatus("from_status"),
    toStatus: bookingStatus("to_status").notNull(),
    actor: actorType("actor").notNull(),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
    staffMemberId: uuid("staff_member_id").references(() => staffMembers.id, {
      onDelete: "restrict",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "booking_status_events_changes_status",
      sql`${t.fromStatus} IS DISTINCT FROM ${t.toStatus}`,
    ),
    check(
      "booking_status_events_staff_actor",
      sql`${t.actor} <> 'staff' OR ${t.staffMemberId} IS NOT NULL`,
    ),
    check(
      "booking_status_events_customer_actor",
      sql`${t.actor} <> 'customer' OR ${t.customerId} IS NOT NULL`,
    ),
    index("booking_status_events_request_idx").on(t.bookingRequestId, t.createdAt),
  ],
);

/** Generic idempotency store for other POST endpoints (enquiries). Rows older than 48 h may be purged. */
export const idempotencyKeys = app.table("idempotency_keys", {
  key: uuid("key").primaryKey(),
  scope: text("scope").notNull(),
  fingerprint: text("fingerprint").notNull(),
  response: jsonb("response"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-day counters for abuse limits (F2.4), e.g. at most 20 stored booking requests per client
 * address and day. `subject` is an HMAC of the normalised address, never the address itself.
 * Incremented with INSERT … ON CONFLICT inside the request transaction, so concurrent requests
 * count correctly and a rolled-back request does not count. Never purged automatically.
 */
export const requestQuotas = app.table(
  "request_quotas",
  {
    scope: text("scope").notNull(),
    subject: text("subject").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.subject, t.day] }),
    check("request_quotas_count_positive", sql`${t.count} > 0`),
  ],
);
