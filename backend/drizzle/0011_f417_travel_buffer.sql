-- F4.17: the owner's fixed travel buffer between consecutive appointments at different physical
-- places. Nullable without a default: NULL means "not configured" and no on-site start times are
-- offered online; 0 is an explicit choice for no buffer. This migration changes no existing row,
-- moves no reservation and touches no booking snapshot. The buffer is enforced by the application
-- under the scheduling lock (app.booking_schedule), not by a constraint, because it depends on the
-- place of each neighbouring appointment.
-- Rollback: ALTER TABLE app.business_settings DROP CONSTRAINT business_settings_travel_buffer;
--           ALTER TABLE app.business_settings DROP COLUMN travel_buffer_minutes;
ALTER TABLE "app"."business_settings" ADD COLUMN "travel_buffer_minutes" integer;--> statement-breakpoint
ALTER TABLE "app"."business_settings" ADD CONSTRAINT "business_settings_travel_buffer" CHECK ("app"."business_settings"."travel_buffer_minutes" IS NULL OR ("app"."business_settings"."travel_buffer_minutes" BETWEEN 0 AND 240 AND "app"."business_settings"."travel_buffer_minutes" % 5 = 0));
