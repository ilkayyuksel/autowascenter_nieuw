ALTER TABLE "app"."booking_requests" ADD COLUMN "customer_account_type" "app"."account_type";--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "company_name" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "vat_number" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "enterprise_number" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_email" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_street" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_house_number" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_box" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_postcode" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_city" text;--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD COLUMN "billing_country" char(2);--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_company_snapshot" CHECK (("app"."booking_requests"."company_name" IS NULL OR "app"."booking_requests"."customer_account_type" = 'business') AND ("app"."booking_requests"."vat_number" IS NULL AND "app"."booking_requests"."enterprise_number" IS NULL AND "app"."booking_requests"."billing_email" IS NULL OR "app"."booking_requests"."company_name" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "app"."booking_requests" ADD CONSTRAINT "booking_requests_billing_snapshot" CHECK (("app"."booking_requests"."billing_street" IS NULL) = ("app"."booking_requests"."billing_house_number" IS NULL) AND ("app"."booking_requests"."billing_street" IS NULL) = ("app"."booking_requests"."billing_postcode" IS NULL) AND ("app"."booking_requests"."billing_street" IS NULL) = ("app"."booking_requests"."billing_city" IS NULL) AND ("app"."booking_requests"."billing_street" IS NULL) = ("app"."booking_requests"."billing_country" IS NULL) AND ("app"."booking_requests"."billing_box" IS NULL OR "app"."booking_requests"."billing_street" IS NOT NULL));--> statement-breakpoint
-- Hand-added (F4.10): the snapshot trigger of 0003 now also protects the contact details, the
-- service address and the new profile snapshot (account type, company, VAT, billing). A later
-- profile change can therefore never rewrite what a request was submitted with. customer_id stays
-- writable (linking guest requests, F3.1). Erasure for privacy reasons is a deliberate
-- maintenance step, not an application action (see docs/DATABASE_DESIGN.md).
-- Rollback: recreate the trigger with the column list of 0003; drop the columns above.
DROP TRIGGER booking_requests_snapshot_immutable ON app.booking_requests;
--> statement-breakpoint
CREATE TRIGGER booking_requests_snapshot_immutable
  BEFORE UPDATE ON app.booking_requests
  FOR EACH ROW EXECUTE FUNCTION app.protect_columns(
    'reference', 'created_at', 'location', 'postcode', 'travel_zone_id', 'travel_zone_name',
    'vehicle_category_id', 'vehicle_category_name', 'preferred_date', 'alternative_date',
    'preferred_period', 'services_subtotal_cents', 'travel_fee_cents', 'on_site_minimum_cents',
    'price_kind', 'total_cents', 'idempotency_key', 'request_fingerprint',
    'contact_first_name', 'contact_last_name', 'contact_email', 'contact_phone', 'street', 'city',
    'covered_garage', 'vehicle_make_model', 'customer_account_type', 'company_name', 'vat_number',
    'enterprise_number', 'billing_email', 'billing_street', 'billing_house_number', 'billing_box',
    'billing_postcode', 'billing_city', 'billing_country'
  );
