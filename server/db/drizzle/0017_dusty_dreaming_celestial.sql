ALTER TABLE "runs" ADD COLUMN "kind" text DEFAULT 'ci' NOT NULL;--> statement-breakpoint
UPDATE "runs" SET "kind" = 'conflict' WHERE "idempotency_key" LIKE 'conflict:%';--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_kind_check" CHECK ("runs"."kind" in ('ci', 'cd', 'security', 'conflict'));
