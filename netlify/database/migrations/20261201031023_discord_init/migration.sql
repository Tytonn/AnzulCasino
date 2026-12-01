CREATE TABLE "discord_timings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "discord_timings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"outcome" text NOT NULL,
	"total_ms" integer NOT NULL,
	"gateway_ms" integer,
	"api_ms" integer,
	"server_ms" integer,
	"api_calls" smallint NOT NULL,
	"deferred" boolean NOT NULL,
	"idle_seconds" integer,
	"reveal_ms" integer,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_timings_kind_check" CHECK ("kind" in ('command', 'button')),
	CONSTRAINT "discord_timings_total_check" CHECK ("total_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "discord_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_discord_id_key" ON "users" ("discord_id");--> statement-breakpoint
CREATE INDEX "discord_timings_at_idx" ON "discord_timings" ("at");