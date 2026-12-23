CREATE TYPE "app"."media_asset_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "app"."media_variant" AS ENUM('thumb', 'standard', 'large');--> statement-breakpoint
CREATE TABLE "app"."media_asset_variants" (
	"asset_id" uuid NOT NULL,
	"variant" "app"."media_variant" NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bytes" integer NOT NULL,
	CONSTRAINT "media_asset_variants_asset_id_variant_pk" PRIMARY KEY("asset_id","variant"),
	CONSTRAINT "media_asset_variants_size" CHECK ("app"."media_asset_variants"."width" > 0 AND "app"."media_asset_variants"."height" > 0 AND "app"."media_asset_variants"."bytes" > 0)
);
--> statement-breakpoint
CREATE TABLE "app"."media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"storage_key" uuid NOT NULL,
	"sha256" text NOT NULL,
	"source_format" text NOT NULL,
	"source_bytes" integer NOT NULL,
	"mime_type" text DEFAULT 'image/webp' NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"status" "app"."media_asset_status" DEFAULT 'active' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_assets_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "media_assets_sha256_format" CHECK ("app"."media_assets"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "media_assets_source_format" CHECK ("app"."media_assets"."source_format" IN ('jpeg', 'png', 'webp')),
	CONSTRAINT "media_assets_mime" CHECK ("app"."media_assets"."mime_type" = 'image/webp'),
	CONSTRAINT "media_assets_source_bytes" CHECK ("app"."media_assets"."source_bytes" > 0),
	CONSTRAINT "media_assets_dimensions" CHECK ("app"."media_assets"."width" > 0 AND "app"."media_assets"."height" > 0),
	CONSTRAINT "media_assets_archived" CHECK (("app"."media_assets"."status" = 'archived') = ("app"."media_assets"."archived_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ALTER COLUMN "image_path" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD COLUMN "image_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "app"."media_asset_variants" ADD CONSTRAINT "media_asset_variants_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "app"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."media_assets" ADD CONSTRAINT "media_assets_created_by_staff_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."staff_members"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_assets_sha256_unique" ON "app"."media_assets" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "media_assets_status_idx" ON "app"."media_assets" USING btree ("status","archived_at");--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD CONSTRAINT "gallery_items_image_asset_id_media_assets_id_fk" FOREIGN KEY ("image_asset_id") REFERENCES "app"."media_assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gallery_items_image_asset_idx" ON "app"."gallery_items" USING btree ("image_asset_id");--> statement-breakpoint
CREATE INDEX "gallery_items_published_order_idx" ON "app"."gallery_items" USING btree ("published","sort_order");--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD CONSTRAINT "gallery_items_one_image" CHECK (("app"."gallery_items"."image_path" IS NULL) <> ("app"."gallery_items"."image_asset_id" IS NULL));--> statement-breakpoint
ALTER TABLE "app"."gallery_items" ADD CONSTRAINT "gallery_items_description_length" CHECK ("app"."gallery_items"."description" IS NULL OR char_length("app"."gallery_items"."description") <= 500);--> statement-breakpoint
-- Hand-added (F4.11): updated_at of media_assets is maintained by the database, like every other
-- mutable table (0001). Existing gallery_items keep their image_path (built-in /media/ image) and
-- satisfy gallery_items_one_image; no row is changed. Rollback: no automatic down migration;
-- restore the pre-migration backup, or (only while no uploaded photo is used) drop the trigger,
-- the two check constraints, the foreign key, both indexes and the columns image_asset_id and
-- description of gallery_items, both media tables and both types, and set image_path NOT NULL.
-- The files in the media volume are not touched by migrations.
CREATE TRIGGER media_assets_set_updated_at
  BEFORE UPDATE ON app.media_assets
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
