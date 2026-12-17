ALTER TABLE "app"."customers" ALTER COLUMN "first_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."customers" ALTER COLUMN "last_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."customers" ALTER COLUMN "phone" DROP NOT NULL;