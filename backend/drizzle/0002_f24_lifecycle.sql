CREATE TABLE "app"."request_quotas" (
	"scope" text NOT NULL,
	"subject" text NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_quotas_scope_subject_day_pk" PRIMARY KEY("scope","subject","day"),
	CONSTRAINT "request_quotas_count_positive" CHECK ("app"."request_quotas"."count" > 0)
);
--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "final_price_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "final_price_basis" jsonb;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "customer_agreed_price_cents" integer;--> statement-breakpoint
-- Backfill (hand-added): rows from before F2.4 keep their data; an agreement refers to the final
-- price that existed when it was recorded. The price basis stays NULL, so such a request needs a
-- price review before confirmation.
UPDATE "app"."booking_requests" SET "final_price_set_at" = "updated_at" WHERE "final_price_cents" IS NOT NULL;--> statement-breakpoint
UPDATE "app"."booking_requests" SET "customer_agreed_price_cents" = "final_price_cents" WHERE "customer_agreed_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_final_price_set_at" CHECK (("app"."booking_requests"."final_price_cents" IS NULL) = ("app"."booking_requests"."final_price_set_at" IS NULL));--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_agreement_matches_final_price" CHECK (("app"."booking_requests"."customer_agreed_at" IS NULL) = ("app"."booking_requests"."customer_agreed_price_cents" IS NULL) AND ("app"."booking_requests"."customer_agreed_price_cents" IS NULL OR "app"."booking_requests"."customer_agreed_price_cents" = "app"."booking_requests"."final_price_cents"));