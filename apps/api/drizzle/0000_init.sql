CREATE TABLE "album_items" (
	"album_id" text NOT NULL,
	"creation_id" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_items_album_id_creation_id_pk" PRIMARY KEY("album_id","creation_id")
);
--> statement-breakpoint
CREATE TABLE "albums" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creations" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text,
	"ip" text,
	"kind" text DEFAULT 'create' NOT NULL,
	"group_id" text,
	"prompt" text NOT NULL,
	"style_id" text,
	"final_prompt" text NOT NULL,
	"aspect" text DEFAULT '1:1' NOT NULL,
	"requested" text DEFAULT 'auto' NOT NULL,
	"model" text,
	"route_source" text,
	"route_reason" text,
	"status" text NOT NULL,
	"error" text,
	"estimate_usd" double precision DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"render_ms" integer,
	"image_id" text,
	"width" integer,
	"height" integer,
	"featured" boolean DEFAULT false NOT NULL,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "images" (
	"id" text PRIMARY KEY NOT NULL,
	"mime" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"thumb_mime" text NOT NULL,
	"thumb_bytes" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text,
	"prompt" text NOT NULL,
	"preset_id" text,
	"auto_pick" jsonb,
	"note" text,
	"featured" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"ok" boolean NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"ms" integer DEFAULT 0 NOT NULL,
	"creation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reimaginings" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text,
	"original_image_id" text NOT NULL,
	"original_prompt" text NOT NULL,
	"original_source" text NOT NULL,
	"original_note" text,
	"creation_id" text NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "albums_visitor_idx" ON "albums" USING btree ("visitor_id");--> statement-breakpoint
CREATE INDEX "creations_visitor_idx" ON "creations" USING btree ("visitor_id","created_at");--> statement-breakpoint
CREATE INDEX "creations_created_idx" ON "creations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "creations_group_idx" ON "creations" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "lab_runs_visitor_idx" ON "lab_runs" USING btree ("visitor_id");--> statement-breakpoint
CREATE INDEX "llm_calls_created_idx" ON "llm_calls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reimaginings_visitor_idx" ON "reimaginings" USING btree ("visitor_id");