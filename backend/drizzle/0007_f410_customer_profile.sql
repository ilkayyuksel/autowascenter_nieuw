CREATE TYPE "app"."account_type" AS ENUM('individual', 'business');--> statement-breakpoint
CREATE TYPE "app"."address_kind" AS ENUM('billing', 'service');--> statement-breakpoint
CREATE TABLE "app"."customer_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" "app"."address_kind" NOT NULL,
	"is_default" boolean DEFAULT true NOT NULL,
	"street" text NOT NULL,
	"house_number" text NOT NULL,
	"box" text,
	"postcode" text NOT NULL,
	"city" text NOT NULL,
	"country" char(2) DEFAULT 'BE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_addresses_street_length" CHECK (char_length("app"."customer_addresses"."street") BETWEEN 1 AND 120),
	CONSTRAINT "customer_addresses_house_number_length" CHECK (char_length("app"."customer_addresses"."house_number") BETWEEN 1 AND 10),
	CONSTRAINT "customer_addresses_box_length" CHECK (char_length("app"."customer_addresses"."box") BETWEEN 1 AND 10),
	CONSTRAINT "customer_addresses_city_length" CHECK (char_length("app"."customer_addresses"."city") BETWEEN 1 AND 80),
	CONSTRAINT "customer_addresses_country" CHECK ("app"."customer_addresses"."country" IN ('BE', 'NL', 'LU', 'FR', 'DE')),
	CONSTRAINT "customer_addresses_postcode_format" CHECK (("app"."customer_addresses"."country" = 'BE' AND "app"."customer_addresses"."postcode" ~ '^[1-9][0-9]{3}$') OR ("app"."customer_addresses"."country" = 'LU' AND "app"."customer_addresses"."postcode" ~ '^[0-9]{4}$') OR ("app"."customer_addresses"."country" = 'NL' AND "app"."customer_addresses"."postcode" ~ '^[1-9][0-9]{3} [A-Z]{2}$') OR ("app"."customer_addresses"."country" IN ('FR', 'DE') AND "app"."customer_addresses"."postcode" ~ '^[0-9]{5}$'))
);
--> statement-breakpoint
CREATE TABLE "app"."customer_companies" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"company_name" text NOT NULL,
	"vat_number" text,
	"enterprise_number" text,
	"billing_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_companies_name_length" CHECK (char_length("app"."customer_companies"."company_name") BETWEEN 1 AND 120),
	CONSTRAINT "customer_companies_vat_format" CHECK ("app"."customer_companies"."vat_number" ~ '^(BE[01][0-9]{9}|[A-Z]{2}[0-9A-Z]{2,12})$'),
	CONSTRAINT "customer_companies_enterprise_format" CHECK ("app"."customer_companies"."enterprise_number" ~ '^[01][0-9]{9}$'),
	CONSTRAINT "customer_companies_billing_email_normalized" CHECK ("app"."customer_companies"."billing_email" = lower(btrim("app"."customer_companies"."billing_email")) AND char_length("app"."customer_companies"."billing_email") BETWEEN 3 AND 254)
);
--> statement-breakpoint
ALTER TABLE "app"."customers" ADD COLUMN "account_type" "app"."account_type";--> statement-breakpoint
ALTER TABLE "app"."customers" ADD COLUMN "onboarding_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."customer_addresses" ADD CONSTRAINT "customer_addresses_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."customer_companies" ADD CONSTRAINT "customer_companies_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "app"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_addresses_customer_idx" ON "app"."customer_addresses" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_addresses_one_default" ON "app"."customer_addresses" USING btree ("customer_id","kind") WHERE "app"."customer_addresses"."is_default";--> statement-breakpoint
ALTER TABLE "app"."customers" ADD CONSTRAINT "customers_onboarding_complete" CHECK ("app"."customers"."onboarding_completed_at" IS NULL OR ("app"."customers"."account_type" IS NOT NULL AND "app"."customers"."first_name" IS NOT NULL AND "app"."customers"."last_name" IS NOT NULL AND "app"."customers"."phone" IS NOT NULL));--> statement-breakpoint
-- Hand-added (F4.10): updated_at of the new profile tables is maintained by the database, like
-- every other mutable table (0001). Rollback: no automatic down migration; restore the
-- pre-migration backup, or drop the two triggers, both tables, the two columns and both types.
CREATE TRIGGER customer_companies_set_updated_at
  BEFORE UPDATE ON app.customer_companies
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER customer_addresses_set_updated_at
  BEFORE UPDATE ON app.customer_addresses
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
