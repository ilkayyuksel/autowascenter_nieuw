import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  integer,
  smallint,
  text,
  time,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { app, timestamps, version } from "./common.ts";
import { staffMembers } from "./people.ts";

/** Exactly one row (id = 1). */
export const businessSettings = app.table(
  "business_settings",
  {
    id: smallint("id").primaryKey().default(1),
    onSiteMinimumCents: integer("on_site_minimum_cents").notNull(),
    maxPreferenceDaysAhead: integer("max_preference_days_ahead").notNull(),
    /**
     * F4.16: minutes between the bookable start times of an appointment, counted from the opening
     * time of the detailing work day. NULL = not configured yet: no slots are offered (no default).
     */
    slotIntervalMinutes: integer("slot_interval_minutes"),
    /**
     * F4.17: minutes the one team needs between consecutive appointments at different physical
     * places (Detailcenter, or another on-site address). NULL = not configured: no on-site start
     * times are offered online. 0 = the owner chose no buffer. No default value.
     */
    travelBufferMinutes: integer("travel_buffer_minutes"),
    timezone: text("timezone").notNull().default("Europe/Brussels"),
    phone: text("phone").notNull(),
    whatsapp: text("whatsapp").notNull(),
    email: text("email").notNull(),
    street: text("street").notNull(),
    postcode: text("postcode").notNull(),
    city: text("city").notNull(),
    vatNumber: text("vat_number").notNull(),
    updatedBy: uuid("updated_by").references(() => staffMembers.id, { onDelete: "set null" }),
    ...timestamps(),
    version: version(),
  },
  (t) => [
    check("business_settings_single_row", sql`${t.id} = 1`),
    check("business_settings_minimum_nonnegative", sql`${t.onSiteMinimumCents} >= 0`),
    check("business_settings_preference_days", sql`${t.maxPreferenceDaysAhead} BETWEEN 1 AND 730`),
    check(
      "business_settings_slot_interval",
      sql`${t.slotIntervalMinutes} IS NULL OR (${t.slotIntervalMinutes} BETWEEN 5 AND 240 AND ${t.slotIntervalMinutes} % 5 = 0)`,
    ),
    check(
      "business_settings_travel_buffer",
      sql`${t.travelBufferMinutes} IS NULL OR (${t.travelBufferMinutes} BETWEEN 0 AND 240 AND ${t.travelBufferMinutes} % 5 = 0)`,
    ),
  ],
);

const weekdayColumns = () => ({
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: smallint("weekday").primaryKey(),
  opensAt: time("opens_at"),
  closesAt: time("closes_at"),
  closed: boolean("closed").notNull().default(false),
  ...timestamps(),
});

/** Opening hours of the carwash and reception, as published on the website. */
export const openingHours = app.table("opening_hours", weekdayColumns(), (t) => [
  check("opening_hours_weekday_range", sql`${t.weekday} BETWEEN 1 AND 7`),
  check(
    "opening_hours_times",
    sql`${t.closed} OR (${t.opensAt} IS NOT NULL AND ${t.closesAt} IS NOT NULL AND ${t.opensAt} < ${t.closesAt})`,
  ),
]);

/**
 * Detailing work hours, configured separately from the opening hours. Empty until the owner sets
 * them: a weekday without a row is not validated; a closed row rejects preferred dates.
 */
export const detailingWorkHours = app.table("detailing_work_hours", weekdayColumns(), (t) => [
  check("detailing_work_hours_weekday_range", sql`${t.weekday} BETWEEN 1 AND 7`),
  check(
    "detailing_work_hours_times",
    sql`${t.closed} OR (${t.opensAt} IS NOT NULL AND ${t.closesAt} IS NOT NULL AND ${t.opensAt} < ${t.closesAt})`,
  ),
]);

export const blockedPeriods = app.table(
  "blocked_periods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    /** Both NULL = whole days. */
    startTime: time("start_time"),
    endTime: time("end_time"),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").references(() => staffMembers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** F3.2: maintained by the `app.set_updated_at()` trigger (migration 0005). */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** F3.2: optimistic locking for the admin API. */
    version: version(),
  },
  (t) => [
    check("blocked_periods_dates_ordered", sql`${t.startsOn} <= ${t.endsOn}`),
    check(
      "blocked_periods_times",
      sql`(${t.startTime} IS NULL AND ${t.endTime} IS NULL) OR (${t.startTime} IS NOT NULL AND ${t.endTime} IS NOT NULL AND ${t.startTime} < ${t.endTime})`,
    ),
    check("blocked_periods_reason_length", sql`char_length(${t.reason}) BETWEEN 1 AND 100`),
  ],
);
