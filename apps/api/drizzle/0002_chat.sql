CREATE TABLE "chat_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"conversation" integer DEFAULT 1 NOT NULL,
	"role" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"action" text,
	"creation_id" text,
	"settings" jsonb,
	"suggestions" jsonb,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_messages_visitor_idx" ON "chat_messages" USING btree ("visitor_id","created_at");