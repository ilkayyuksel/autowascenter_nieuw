ALTER TABLE "app"."blocked_periods" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."blocked_periods" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Hand-added (F3.2): updated_at of blocked periods is maintained by the database, like every other
-- mutable table (0001). Existing rows keep version 1. Rollback: drop the trigger and the three
-- columns; no data depends on them.
CREATE TRIGGER blocked_periods_set_updated_at
  BEFORE UPDATE ON app.blocked_periods
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
