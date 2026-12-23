import { integer, pgSchema, timestamp } from "drizzle-orm/pg-core";
import {
  actorTypes,
  bookingStatuses,
  locationTypes,
  priceKinds,
  serviceRoles,
} from "../../../../packages/domain/src/index.ts";

/** All application tables live in schema `app`; `public` is not used. */
export const app = pgSchema("app");

export const locationType = app.enum("location_type", locationTypes);
export const priceKind = app.enum("price_kind", priceKinds);
export const serviceRole = app.enum("service_role", serviceRoles);
export const preferredPeriod = app.enum("preferred_period", [
  "morning",
  "afternoon",
  "no_preference",
]);
export const bookingStatus = app.enum("booking_status", bookingStatuses);
export const actorType = app.enum("actor_type", actorTypes);
export const enquiryType = app.enum("enquiry_type", ["contact", "business_quote", "gift_card"]);
export const enquiryStatus = app.enum("enquiry_status", [
  "new",
  "in_progress",
  "answered",
  "archived",
]);
export const staffRole = app.enum("staff_role", ["owner", "staff"]);
/** F4.10: a customer account is private (individual) or a company (business). */
export const accountType = app.enum("account_type", ["individual", "business"]);
export const addressKind = app.enum("address_kind", ["billing", "service"]);

export const bookingReferenceSeq = app.sequence("booking_reference_seq", { startWith: 1 });
export const enquiryReferenceSeq = app.sequence("enquiry_reference_seq", { startWith: 1 });

export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Maintained by the `app.set_updated_at()` trigger (migration 0001). */
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Optimistic locking for rows an admin edits. */
export const version = () => integer("version").notNull().default(1);

/** F4.11: an uploaded image is active (may be served) or archived (waiting for cleanup). */
export const mediaAssetStatus = app.enum("media_asset_status", ["active", "archived"]);
/** F4.11: the WebP sizes generated for every upload (backend/src/media/images.ts). */
export const mediaVariant = app.enum("media_variant", ["thumb", "standard", "large"]);
