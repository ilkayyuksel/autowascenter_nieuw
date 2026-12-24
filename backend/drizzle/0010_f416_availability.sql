ALTER TABLE "app"."booking_requests" DROP CONSTRAINT "booking_requests_schedule_only_when_planned";--> statement-breakpoint
ALTER TABLE "app"."business_settings" ADD COLUMN "slot_interval_minutes" integer;--> statement-breakpoint
ALTER TABLE "app"."business_settings" ADD CONSTRAINT "business_settings_slot_interval" CHECK ("app"."business_settings"."slot_interval_minutes" IS NULL OR ("app"."business_settings"."slot_interval_minutes" BETWEEN 5 AND 240 AND "app"."business_settings"."slot_interval_minutes" % 5 = 0));--> statement-breakpoint
-- Hand-added (F4.16): a request submitted with a chosen start time holds that slot of the one
-- detailing team (Detailcenter and on site alike) for as long as it is active. The exclusion
-- constraint of 0001 covered only confirmed and completed appointments; it now covers every row
-- with a slot that is not cancelled, so two parallel submissions (or a submission and a staff
-- confirmation) can never both hold overlapping times: PostgreSQL refuses the second one.
-- Rows without a slot (requests from before F4.16, or after a reschedule) are left out: a NULL
-- range would otherwise be unbounded. Cancelled rows keep their times as history and free the
-- capacity. Existing data already satisfies the new rule (only confirmed/completed rows had a
-- slot, and those never overlapped), so this migration changes no row.
-- Rollback: drop the constraint and recreate it with WHERE (status IN ('confirmed', 'completed'))
-- after cancelling or clearing the slots of open requests; re-add the check
-- booking_requests_schedule_only_when_planned; drop business_settings.slot_interval_minutes.
ALTER TABLE app.booking_requests DROP CONSTRAINT booking_requests_no_overlap;
--> statement-breakpoint
ALTER TABLE app.booking_requests
  ADD CONSTRAINT booking_requests_no_overlap
  EXCLUDE USING gist (tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&)
  WHERE (status <> 'cancelled' AND scheduled_start_at IS NOT NULL);
