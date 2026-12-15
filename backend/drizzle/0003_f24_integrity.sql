-- Hand-written migration (F2.4), do not regenerate. Holds what the Drizzle DSL cannot express.
-- Rollback: no automatic down migration. Restore the pre-migration backup, or drop the triggers
-- named below and recreate booking_status_events_append_only as BEFORE UPDATE only.

-- 1. Status history is append-only for deletes too (0001 only blocked UPDATE). This also blocks
--    deleting a booking request through the cascade: history is never removed automatically.
--    Erasure for privacy reasons is a deliberate maintenance step, not an application action.
DROP TRIGGER booking_status_events_append_only ON app.booking_status_events;
--> statement-breakpoint
CREATE TRIGGER booking_status_events_append_only
  BEFORE UPDATE OR DELETE ON app.booking_status_events
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();
--> statement-breakpoint
-- 2. Snapshot columns never change after insert. Staff work with final_price_*, status and
--    schedule columns; what the customer requested and saw stays as it was.
CREATE FUNCTION app.protect_columns() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
DECLARE
  col text;
  old_row jsonb := to_jsonb(OLD);
  new_row jsonb := to_jsonb(NEW);
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF old_row -> col IS DISTINCT FROM new_row -> col THEN
      RAISE EXCEPTION '%.% is part of the request snapshot and cannot change', TG_TABLE_NAME, col
        USING ERRCODE = 'restrict_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER booking_requests_snapshot_immutable
  BEFORE UPDATE ON app.booking_requests
  FOR EACH ROW EXECUTE FUNCTION app.protect_columns(
    'reference', 'created_at', 'location', 'postcode', 'travel_zone_id', 'travel_zone_name',
    'vehicle_category_id', 'vehicle_category_name', 'preferred_date', 'alternative_date',
    'preferred_period', 'services_subtotal_cents', 'travel_fee_cents', 'on_site_minimum_cents',
    'price_kind', 'total_cents', 'idempotency_key', 'request_fingerprint'
  );
--> statement-breakpoint
-- Items: only the resolved duration may be filled in at confirmation; items are never deleted.
CREATE TRIGGER booking_request_items_snapshot_immutable
  BEFORE UPDATE ON app.booking_request_items
  FOR EACH ROW EXECUTE FUNCTION app.protect_columns(
    'booking_request_id', 'service_id', 'service_slug', 'service_name', 'role', 'price_kind',
    'amount_cents', 'sort_order', 'created_at'
  );
--> statement-breakpoint
CREATE TRIGGER booking_request_items_no_delete
  BEFORE DELETE ON app.booking_request_items
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();
--> statement-breakpoint
-- 3. updated_at of the new quota table, like every other mutable table.
CREATE TRIGGER request_quotas_set_updated_at
  BEFORE UPDATE ON app.request_quotas
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
