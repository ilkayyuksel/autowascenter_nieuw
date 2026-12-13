-- Hand-written migration, do not regenerate. Holds what the Drizzle DSL cannot express.
-- Rollback: there is no automatic down migration. Restore the pre-migration backup, or run the
-- statements in docs/DATABASE_DESIGN.md ("Terugdraaien") by hand.

-- 1. updated_at is maintained by the database, not by application code.
CREATE FUNCTION app.set_updated_at() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers', 'customer_vehicles', 'staff_members',
    'vehicle_categories', 'service_categories', 'services', 'service_offers', 'service_durations',
    'travel_zones', 'postcode_zone_rules',
    'business_settings', 'opening_hours', 'detailing_work_hours',
    'booking_requests', 'enquiries', 'promotions', 'gallery_items'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()',
      t || '_set_updated_at', t
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
-- 2. One team (decision B5): confirmed or completed appointments may never overlap, globally.
--    Half-open ranges: an appointment may start exactly when the previous one ends. Cancelled
--    requests keep their times for history but no longer block the calendar.
ALTER TABLE app.booking_requests
  ADD CONSTRAINT booking_requests_no_overlap
  EXCLUDE USING gist (tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&)
  WHERE (status IN ('confirmed', 'completed'));
--> statement-breakpoint
-- 3. Booking status history is append-only: rows cannot be changed afterwards.
CREATE FUNCTION app.reject_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER booking_status_events_append_only
  BEFORE UPDATE ON app.booking_status_events
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON app.audit_log
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();
