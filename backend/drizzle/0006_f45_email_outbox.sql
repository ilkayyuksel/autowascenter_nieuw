CREATE TYPE "app"."email_audience" AS ENUM('business', 'customer');--> statement-breakpoint
CREATE TYPE "app"."email_status" AS ENUM('pending', 'sending', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "app"."email_template" AS ENUM('contact_internal', 'contact_confirmation', 'business_quote_internal', 'business_quote_confirmation', 'gift_card_internal', 'gift_card_confirmation', 'booking_internal', 'booking_confirmation');--> statement-breakpoint
CREATE TABLE "app"."email_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template" "app"."email_template" NOT NULL,
	"audience" "app"."email_audience" NOT NULL,
	"enquiry_id" uuid,
	"booking_request_id" uuid,
	"status" "app"."email_status" DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"message_id" text NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_outbox_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "email_outbox_one_source" CHECK (("app"."email_outbox"."enquiry_id" IS NOT NULL)::int + ("app"."email_outbox"."booking_request_id" IS NOT NULL)::int = 1),
	CONSTRAINT "email_outbox_attempts_range" CHECK ("app"."email_outbox"."attempts" BETWEEN 0 AND 100),
	CONSTRAINT "email_outbox_last_error_length" CHECK (char_length("app"."email_outbox"."last_error") <= 64),
	CONSTRAINT "email_outbox_sent_at" CHECK (("app"."email_outbox"."status" = 'sent') = ("app"."email_outbox"."sent_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "app"."email_outbox" ADD CONSTRAINT "email_outbox_enquiry_id_enquiries_id_fk" FOREIGN KEY ("enquiry_id") REFERENCES "app"."enquiries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."email_outbox" ADD CONSTRAINT "email_outbox_booking_request_id_booking_requests_id_fk" FOREIGN KEY ("booking_request_id") REFERENCES "app"."booking_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_outbox_enquiry_template_key" ON "app"."email_outbox" USING btree ("enquiry_id","template");--> statement-breakpoint
CREATE UNIQUE INDEX "email_outbox_booking_template_key" ON "app"."email_outbox" USING btree ("booking_request_id","template");--> statement-breakpoint
CREATE INDEX "email_outbox_due_idx" ON "app"."email_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
-- Hand-added (F4.5): updated_at is maintained by the database, like every other mutable table
-- (0001). Rollback: drop the table and the three enum types; no other table depends on them.
CREATE TRIGGER email_outbox_set_updated_at
  BEFORE UPDATE ON app.email_outbox
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
