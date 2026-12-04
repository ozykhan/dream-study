ALTER TABLE "creations" ADD COLUMN "provider" text DEFAULT 'singular' NOT NULL;--> statement-breakpoint
ALTER TABLE "creations" ADD COLUMN "source_image_id" text;