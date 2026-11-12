CREATE TABLE "provider_limits" (
	"provider" text PRIMARY KEY NOT NULL,
	"limited_until" timestamp with time zone NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_limits_provider_check" CHECK ("provider_limits"."provider" in ('codex', 'claude', 'cursor'))
);
