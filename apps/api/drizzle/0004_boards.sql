CREATE TABLE "board_pins" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"kind" text NOT NULL,
	"creation_id" text,
	"image_id" text,
	"tag" text NOT NULL,
	"caption" text,
	"caption_by_visitor" boolean DEFAULT false NOT NULL,
	"note" text,
	"hero" boolean DEFAULT false NOT NULL,
	"reading" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boards" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"influence" integer DEFAULT 75 NOT NULL,
	"palette_locked" boolean DEFAULT false NOT NULL,
	"palette" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_boards" (
	"visitor_id" text NOT NULL,
	"conversation" integer NOT NULL,
	"board_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_boards_visitor_id_conversation_pk" PRIMARY KEY("visitor_id","conversation")
);
--> statement-breakpoint
CREATE INDEX "board_pins_board_idx" ON "board_pins" USING btree ("board_id","created_at");--> statement-breakpoint
CREATE INDEX "boards_visitor_idx" ON "boards" USING btree ("visitor_id","updated_at");--> statement-breakpoint
CREATE INDEX "thread_boards_board_idx" ON "thread_boards" USING btree ("board_id");