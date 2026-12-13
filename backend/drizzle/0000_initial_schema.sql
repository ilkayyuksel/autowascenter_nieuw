CREATE SCHEMA "app";
--> statement-breakpoint
CREATE TYPE "app"."actor_type" AS ENUM('customer', 'guest', 'staff', 'system');--> statement-breakpoint
CREATE TYPE "app"."booking_status" AS ENUM('requested', 'under_review', 'accepted', 'confirmed', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "app"."enquiry_status" AS ENUM('new', 'in_progress', 'answered', 'archived');--> statement-breakpoint
CREATE TYPE "app"."enquiry_type" AS ENUM('contact', 'business_quote', 'gift_card');--> statement-breakpoint
CREATE TYPE "app"."location_type" AS ENUM('detailcenter', 'on_site');--> statement-breakpoint
CREATE TYPE "app"."preferred_period" AS ENUM('morning', 'afternoon', 'no_preference');--> statement-breakpoint
CREATE TYPE "app"."price_kind" AS ENUM('exact', 'from', 'on_request');--> statement-breakpoint
CREATE TYPE "app"."service_role" AS ENUM('main', 'extra');--> statement-breakpoint
CREATE TYPE "app"."staff_role" AS ENUM('owner', 'staff');--> statement-breakpoint
CREATE SEQUENCE "app"."booking_reference_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "app"."enquiry_reference_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "app"."customer_vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"vehicle_category_id" uuid NOT NULL,
	"make_model" text,
	"label" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_vehicles_make_model_length" CHECK (char_length("app"."customer_vehicles"."make_model") <= 100),
	CONSTRAINT "customer_vehicles_label_length" CHECK (char_length("app"."customer_vehicles"."label") <= 60)
);
--> statement-breakpoint
CREATE TABLE "app"."customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clerk_user_id" text,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified_at" timestamp with time zone,
	"phone" text NOT NULL,
	"anonymized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customers_clerk_user_id_unique" UNIQUE("clerk_user_id"),
	CONSTRAINT "customers_first_name_length" CHECK (char_length("app"."customers"."first_name") BETWEEN 1 AND 60),
	CONSTRAINT "customers_last_name_length" CHECK (char_length("app"."customers"."last_name") BETWEEN 1 AND 80),
	CONSTRAINT "customers_email_normalized" CHECK ("app"."customers"."email" = lower(btrim("app"."customers"."email")) AND char_length("app"."customers"."email") BETWEEN 3 AND 254),
	CONSTRAINT "customers_phone_length" CHECK (char_length("app"."customers"."phone") <= 30)
);
--> statement-breakpoint
CREATE TABLE "app"."staff_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clerk_user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"role" "app"."staff_role" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "staff_members_clerk_user_id_unique" UNIQUE("clerk_user_id")
);
--> statement-breakpoint
CREATE TABLE "app"."postcode_zone_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"zone_id" uuid NOT NULL,
	"postcode_from" integer NOT NULL,
	"postcode_to" integer NOT NULL,
	"priority" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "postcode_zone_rules_range_priority_unique" UNIQUE("postcode_from","postcode_to","priority"),
	CONSTRAINT "postcode_zone_rules_from_range" CHECK ("app"."postcode_zone_rules"."postcode_from" BETWEEN 1000 AND 9999),
	CONSTRAINT "postcode_zone_rules_to_range" CHECK ("app"."postcode_zone_rules"."postcode_to" BETWEEN 1000 AND 9999),
	CONSTRAINT "postcode_zone_rules_ordered" CHECK ("app"."postcode_zone_rules"."postcode_to" >= "app"."postcode_zone_rules"."postcode_from")
);
--> statement-breakpoint
CREATE TABLE "app"."service_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "service_categories_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "app"."service_durations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" uuid NOT NULL,
	"vehicle_category_id" uuid,
	"location" "app"."location_type",
	"duration_minutes" integer NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "service_durations_scope_unique" UNIQUE NULLS NOT DISTINCT("service_id","vehicle_category_id","location"),
	CONSTRAINT "service_durations_minutes_range" CHECK ("app"."service_durations"."duration_minutes" BETWEEN 1 AND 1440)
);
--> statement-breakpoint
CREATE TABLE "app"."service_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" uuid NOT NULL,
	"vehicle_category_id" uuid NOT NULL,
	"location" "app"."location_type" NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"price_kind" "app"."price_kind" NOT NULL,
	"amount_cents" integer,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "service_offers_service_vehicle_location_unique" UNIQUE("service_id","vehicle_category_id","location"),
	CONSTRAINT "service_offers_amount_matches_kind" CHECK (("app"."service_offers"."price_kind" = 'on_request') = ("app"."service_offers"."amount_cents" IS NULL)),
	CONSTRAINT "service_offers_amount_nonnegative" CHECK ("app"."service_offers"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "app"."services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"role" "app"."service_role" NOT NULL,
	"exclusive_group" text,
	"requires_covered_garage_on_site" boolean DEFAULT false NOT NULL,
	"bookable" boolean DEFAULT true NOT NULL,
	"visible" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"image_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "services_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "app"."travel_zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"fee_cents" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "travel_zones_slug_unique" UNIQUE("slug"),
	CONSTRAINT "travel_zones_fee_nonnegative" CHECK ("app"."travel_zones"."fee_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "app"."vehicle_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"examples" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "vehicle_categories_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "app"."blocked_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"start_time" time,
	"end_time" time,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blocked_periods_dates_ordered" CHECK ("app"."blocked_periods"."starts_on" <= "app"."blocked_periods"."ends_on"),
	CONSTRAINT "blocked_periods_times" CHECK (("app"."blocked_periods"."start_time" IS NULL AND "app"."blocked_periods"."end_time" IS NULL) OR ("app"."blocked_periods"."start_time" IS NOT NULL AND "app"."blocked_periods"."end_time" IS NOT NULL AND "app"."blocked_periods"."start_time" < "app"."blocked_periods"."end_time")),
	CONSTRAINT "blocked_periods_reason_length" CHECK (char_length("app"."blocked_periods"."reason") BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "app"."business_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"on_site_minimum_cents" integer NOT NULL,
	"max_preference_days_ahead" integer NOT NULL,
	"timezone" text DEFAULT 'Europe/Brussels' NOT NULL,
	"phone" text NOT NULL,
	"whatsapp" text NOT NULL,
	"email" text NOT NULL,
	"street" text NOT NULL,
	"postcode" text NOT NULL,
	"city" text NOT NULL,
	"vat_number" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "business_settings_single_row" CHECK ("app"."business_settings"."id" = 1),
	CONSTRAINT "business_settings_minimum_nonnegative" CHECK ("app"."business_settings"."on_site_minimum_cents" >= 0),
	CONSTRAINT "business_settings_preference_days" CHECK ("app"."business_settings"."max_preference_days_ahead" BETWEEN 1 AND 730)
);
--> statement-breakpoint
CREATE TABLE "app"."detailing_work_hours" (
	"weekday" smallint PRIMARY KEY NOT NULL,
	"opens_at" time,
	"closes_at" time,
	"closed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "detailing_work_hours_weekday_range" CHECK ("app"."detailing_work_hours"."weekday" BETWEEN 1 AND 7),
	CONSTRAINT "detailing_work_hours_times" CHECK ("app"."detailing_work_hours"."closed" OR ("app"."detailing_work_hours"."opens_at" IS NOT NULL AND "app"."detailing_work_hours"."closes_at" IS NOT NULL AND "app"."detailing_work_hours"."opens_at" < "app"."detailing_work_hours"."closes_at"))
);
--> statement-breakpoint
CREATE TABLE "app"."opening_hours" (
	"weekday" smallint PRIMARY KEY NOT NULL,
	"opens_at" time,
	"closes_at" time,
	"closed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_hours_weekday_range" CHECK ("app"."opening_hours"."weekday" BETWEEN 1 AND 7),
	CONSTRAINT "opening_hours_times" CHECK ("app"."opening_hours"."closed" OR ("app"."opening_hours"."opens_at" IS NOT NULL AND "app"."opening_hours"."closes_at" IS NOT NULL AND "app"."opening_hours"."opens_at" < "app"."opening_hours"."closes_at"))
);
--> statement-breakpoint
CREATE TABLE "app"."booking_request_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_request_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"service_slug" text NOT NULL,
	"service_name" text NOT NULL,
	"role" "app"."service_role" NOT NULL,
	"price_kind" "app"."price_kind" NOT NULL,
	"amount_cents" integer,
	"duration_minutes" integer,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_request_items_request_service_unique" UNIQUE("booking_request_id","service_id"),
	CONSTRAINT "booking_request_items_amount_matches_kind" CHECK (("app"."booking_request_items"."price_kind" = 'on_request') = ("app"."booking_request_items"."amount_cents" IS NULL)),
	CONSTRAINT "booking_request_items_amount_nonnegative" CHECK ("app"."booking_request_items"."amount_cents" >= 0),
	CONSTRAINT "booking_request_items_duration_range" CHECK ("app"."booking_request_items"."duration_minutes" BETWEEN 1 AND 1440)
);
--> statement-breakpoint
CREATE TABLE "app"."booking_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"status" "app"."booking_status" DEFAULT 'requested' NOT NULL,
	"customer_id" uuid,
	"contact_first_name" text NOT NULL,
	"contact_last_name" text NOT NULL,
	"contact_email" text NOT NULL,
	"contact_phone" text NOT NULL,
	"location" "app"."location_type" NOT NULL,
	"postcode" char(4),
	"street" text,
	"city" text,
	"travel_zone_id" uuid,
	"travel_zone_name" text,
	"covered_garage" boolean,
	"vehicle_category_id" uuid NOT NULL,
	"vehicle_category_name" text NOT NULL,
	"customer_vehicle_id" uuid,
	"vehicle_make_model" text,
	"preferred_date" date NOT NULL,
	"alternative_date" date,
	"preferred_period" "app"."preferred_period" NOT NULL,
	"notes" text,
	"services_subtotal_cents" integer NOT NULL,
	"travel_fee_cents" integer DEFAULT 0 NOT NULL,
	"on_site_minimum_cents" integer,
	"price_kind" "app"."price_kind" NOT NULL,
	"total_cents" integer,
	"final_price_cents" integer,
	"customer_agreed_at" timestamp with time zone,
	"total_duration_minutes" integer,
	"scheduled_start_at" timestamp with time zone,
	"scheduled_end_at" timestamp with time zone,
	"admin_notes" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_actor" "app"."actor_type",
	"cancellation_reason" text,
	"idempotency_key" uuid,
	"request_fingerprint" text NOT NULL,
	"source" text DEFAULT 'web' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "booking_requests_reference_unique" UNIQUE("reference"),
	CONSTRAINT "booking_requests_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "booking_requests_reference_format" CHECK ("app"."booking_requests"."reference" ~ '^AW-[0-9]{4}-[0-9]{5,}$'),
	CONSTRAINT "booking_requests_on_site_address" CHECK ("app"."booking_requests"."location" <> 'on_site' OR ("app"."booking_requests"."postcode" ~ '^[0-9]{4}$' AND "app"."booking_requests"."travel_zone_id" IS NOT NULL AND "app"."booking_requests"."travel_zone_name" IS NOT NULL AND "app"."booking_requests"."on_site_minimum_cents" IS NOT NULL)),
	CONSTRAINT "booking_requests_detailcenter_no_travel" CHECK ("app"."booking_requests"."location" = 'on_site' OR "app"."booking_requests"."travel_fee_cents" = 0),
	CONSTRAINT "booking_requests_amounts_nonnegative" CHECK ("app"."booking_requests"."services_subtotal_cents" >= 0 AND "app"."booking_requests"."travel_fee_cents" >= 0 AND ("app"."booking_requests"."final_price_cents" IS NULL OR "app"."booking_requests"."final_price_cents" >= 0) AND ("app"."booking_requests"."on_site_minimum_cents" IS NULL OR "app"."booking_requests"."on_site_minimum_cents" >= 0)),
	CONSTRAINT "booking_requests_total_matches_kind" CHECK (("app"."booking_requests"."price_kind" = 'on_request') = ("app"."booking_requests"."total_cents" IS NULL)),
	CONSTRAINT "booking_requests_total_duration_positive" CHECK ("app"."booking_requests"."total_duration_minutes" > 0),
	CONSTRAINT "booking_requests_alternative_date_differs" CHECK ("app"."booking_requests"."alternative_date" IS NULL OR "app"."booking_requests"."alternative_date" <> "app"."booking_requests"."preferred_date"),
	CONSTRAINT "booking_requests_notes_length" CHECK (char_length("app"."booking_requests"."notes") <= 1000),
	CONSTRAINT "booking_requests_make_model_length" CHECK (char_length("app"."booking_requests"."vehicle_make_model") <= 100),
	CONSTRAINT "booking_requests_schedule_pair" CHECK (("app"."booking_requests"."scheduled_start_at" IS NULL) = ("app"."booking_requests"."scheduled_end_at" IS NULL) AND ("app"."booking_requests"."scheduled_end_at" IS NULL OR "app"."booking_requests"."scheduled_end_at" > "app"."booking_requests"."scheduled_start_at")),
	CONSTRAINT "booking_requests_schedule_only_when_planned" CHECK ("app"."booking_requests"."scheduled_start_at" IS NULL OR "app"."booking_requests"."status" IN ('confirmed', 'completed', 'cancelled')),
	CONSTRAINT "booking_requests_confirmed_complete" CHECK ("app"."booking_requests"."status" NOT IN ('confirmed', 'completed') OR ("app"."booking_requests"."scheduled_start_at" IS NOT NULL AND "app"."booking_requests"."total_duration_minutes" IS NOT NULL AND "app"."booking_requests"."final_price_cents" IS NOT NULL AND "app"."booking_requests"."customer_agreed_at" IS NOT NULL)),
	CONSTRAINT "booking_requests_cancelled_at" CHECK ("app"."booking_requests"."status" <> 'cancelled' OR "app"."booking_requests"."cancelled_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "app"."booking_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_request_id" uuid NOT NULL,
	"from_status" "app"."booking_status",
	"to_status" "app"."booking_status" NOT NULL,
	"actor" "app"."actor_type" NOT NULL,
	"customer_id" uuid,
	"staff_member_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_status_events_changes_status" CHECK ("app"."booking_status_events"."from_status" IS DISTINCT FROM "app"."booking_status_events"."to_status"),
	CONSTRAINT "booking_status_events_staff_actor" CHECK ("app"."booking_status_events"."actor" <> 'staff' OR "app"."booking_status_events"."staff_member_id" IS NOT NULL),
	CONSTRAINT "booking_status_events_customer_actor" CHECK ("app"."booking_status_events"."actor" <> 'customer' OR "app"."booking_status_events"."customer_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "app"."idempotency_keys" (
	"key" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"fingerprint" text NOT NULL,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "app"."audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"staff_member_id" uuid,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_action" CHECK ("app"."audit_log"."action" IN ('create', 'update', 'delete', 'transition'))
);
--> statement-breakpoint
CREATE TABLE "app"."enquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"type" "app"."enquiry_type" NOT NULL,
	"status" "app"."enquiry_status" DEFAULT 'new' NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"subject" text NOT NULL,
	"message" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"customer_id" uuid,
	"handled_by" uuid,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "enquiries_reference_unique" UNIQUE("reference"),
	CONSTRAINT "enquiries_reference_format" CHECK ("app"."enquiries"."reference" ~ '^AV-[0-9]{4}-[0-9]{5,}$'),
	CONSTRAINT "enquiries_message_length" CHECK (char_length("app"."enquiries"."message") <= 2000),
	CONSTRAINT "enquiries_details_object" CHECK (jsonb_typeof("app"."enquiries"."details") = 'object')
);
--> statement-breakpoint
CREATE TABLE "app"."gallery_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"kind" text NOT NULL,
	"image_path" text NOT NULL,
	"after_image_path" text,
	"alt" text NOT NULL,
	"result_consent" boolean DEFAULT false NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_items_category" CHECK ("app"."gallery_items"."category" IN ('carwash', 'detailing')),
	CONSTRAINT "gallery_items_kind" CHECK ("app"."gallery_items"."kind" IN ('atmosphere', 'result')),
	CONSTRAINT "gallery_items_after_image_only_result" CHECK ("app"."gallery_items"."kind" = 'result' OR "app"."gallery_items"."after_image_path" IS NULL),
	CONSTRAINT "gallery_items_result_consent" CHECK ("app"."gallery_items"."kind" <> 'result' OR "app"."gallery_items"."result_consent")
);
--> statement-breakpoint
CREATE TABLE "app"."promotion_services" (
	"promotion_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	CONSTRAINT "promotion_services_promotion_id_service_id_pk" PRIMARY KEY("promotion_id","service_id")
);
--> statement-breakpoint
CREATE TABLE "app"."promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"discount_percent" smallint NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"reference_price_cents" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "promotions_discount_range" CHECK ("app"."promotions"."discount_percent" BETWEEN 1 AND 100),
	CONSTRAINT "promotions_dates_ordered" CHECK ("app"."promotions"."starts_on" <= "app"."promotions"."ends_on"),
	CONSTRAINT "promotions_reference_price_nonnegative" CHECK ("app"."promotions"."reference_price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "app"."customer_vehicles" ADD CONSTRAINT "customer_vehicles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."customer_vehicles" ADD CONSTRAINT "customer_vehicles_vehicle_category_id_vehicle_categories_id_fk" FOREIGN KEY ("vehicle_category_id") REFERENCES "app"."vehicle_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."postcode_zone_rules" ADD CONSTRAINT "postcode_zone_rules_zone_id_travel_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "app"."travel_zones"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_durations" ADD CONSTRAINT "service_durations_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "app"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_durations" ADD CONSTRAINT "service_durations_vehicle_category_id_vehicle_categories_id_fk" FOREIGN KEY ("vehicle_category_id") REFERENCES "app"."vehicle_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_durations" ADD CONSTRAINT "service_durations_updated_by_staff_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_offers" ADD CONSTRAINT "service_offers_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "app"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_offers" ADD CONSTRAINT "service_offers_vehicle_category_id_vehicle_categories_id_fk" FOREIGN KEY ("vehicle_category_id") REFERENCES "app"."vehicle_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."service_offers" ADD CONSTRAINT "service_offers_updated_by_staff_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."services" ADD CONSTRAINT "services_category_id_service_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "app"."service_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."blocked_periods" ADD CONSTRAINT "blocked_periods_created_by_staff_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."business_settings" ADD CONSTRAINT "business_settings_updated_by_staff_members_id_fk" FOREIGN KEY ("updated_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_request_items" ADD CONSTRAINT "booking_request_items_booking_request_id_booking_requests_id_fk" FOREIGN KEY ("booking_request_id") REFERENCES "app"."booking_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_request_items" ADD CONSTRAINT "booking_request_items_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "app"."services"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_travel_zone_id_travel_zones_id_fk" FOREIGN KEY ("travel_zone_id") REFERENCES "app"."travel_zones"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_vehicle_category_id_vehicle_categories_id_fk" FOREIGN KEY ("vehicle_category_id") REFERENCES "app"."vehicle_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_customer_vehicle_id_customer_vehicles_id_fk" FOREIGN KEY ("customer_vehicle_id") REFERENCES "app"."customer_vehicles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_status_events" ADD CONSTRAINT "booking_status_events_booking_request_id_booking_requests_id_fk" FOREIGN KEY ("booking_request_id") REFERENCES "app"."booking_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_status_events" ADD CONSTRAINT "booking_status_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booking_status_events" ADD CONSTRAINT "booking_status_events_staff_member_id_staff_members_id_fk" FOREIGN KEY ("staff_member_id") REFERENCES "app"."staff_members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."audit_log" ADD CONSTRAINT "audit_log_staff_member_id_staff_members_id_fk" FOREIGN KEY ("staff_member_id") REFERENCES "app"."staff_members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."enquiries" ADD CONSTRAINT "enquiries_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."enquiries" ADD CONSTRAINT "enquiries_handled_by_staff_members_id_fk" FOREIGN KEY ("handled_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."promotion_services" ADD CONSTRAINT "promotion_services_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "app"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."promotion_services" ADD CONSTRAINT "promotion_services_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "app"."services"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."promotions" ADD CONSTRAINT "promotions_created_by_staff_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."staff_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_vehicles_customer_idx" ON "app"."customer_vehicles" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customers_email_idx" ON "app"."customers" USING btree ("email");--> statement-breakpoint
CREATE INDEX "postcode_zone_rules_zone_idx" ON "app"."postcode_zone_rules" USING btree ("zone_id");--> statement-breakpoint
CREATE INDEX "service_offers_vehicle_idx" ON "app"."service_offers" USING btree ("vehicle_category_id");--> statement-breakpoint
CREATE INDEX "services_category_idx" ON "app"."services" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "booking_requests_status_created_idx" ON "app"."booking_requests" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "booking_requests_customer_created_idx" ON "app"."booking_requests" USING btree ("customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "booking_requests_preferred_date_idx" ON "app"."booking_requests" USING btree ("preferred_date");--> statement-breakpoint
CREATE INDEX "booking_requests_contact_email_idx" ON "app"."booking_requests" USING btree (lower("contact_email"));--> statement-breakpoint
CREATE INDEX "booking_requests_scheduled_start_idx" ON "app"."booking_requests" USING btree ("scheduled_start_at") WHERE "app"."booking_requests"."scheduled_start_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "booking_status_events_request_idx" ON "app"."booking_status_events" USING btree ("booking_request_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "app"."audit_log" USING btree ("entity","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "enquiries_status_created_idx" ON "app"."enquiries" USING btree ("status","created_at" DESC NULLS LAST);