CREATE TABLE "web_searches" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"query" text NOT NULL,
	"provider" text NOT NULL,
	"ok" boolean NOT NULL,
	"cached" boolean DEFAULT false NOT NULL,
	"results" jsonb,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"ms" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "web_searches_query_idx" ON "web_searches" USING btree ("query","created_at");--> statement-breakpoint
CREATE INDEX "web_searches_visitor_idx" ON "web_searches" USING btree ("visitor_id","created_at");