CREATE TABLE "conflict_resolutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"requested_by_user_id" uuid,
	"pr_number" integer,
	"source_branch" text,
	"target_branch" text,
	"source_sha" text,
	"target_sha" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"reason" text,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conflict_resolutions_status_check" CHECK ("conflict_resolutions"."status" in ('requested', 'queued', 'refused')),
	CONSTRAINT "conflict_resolutions_trigger_check" CHECK ("conflict_resolutions"."trigger" in ('manual', 'automatic')),
	CONSTRAINT "conflict_resolutions_reason_check" CHECK ("conflict_resolutions"."reason" is null or "conflict_resolutions"."reason" in ('not_found', 'not_open', 'cross_repository', 'unsupported', 'no_conflict', 'checking', 'healing_off', 'daily_limit', 'unavailable')),
	CONSTRAINT "conflict_resolutions_target_check" CHECK ("conflict_resolutions"."pr_number" is not null or ("conflict_resolutions"."source_branch" is not null and "conflict_resolutions"."target_branch" is not null))
);
--> statement-breakpoint
ALTER TABLE "repository_heal_settings" ADD COLUMN "resolve_conflicts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "conflict_resolutions" ADD CONSTRAINT "conflict_resolutions_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conflict_resolutions" ADD CONSTRAINT "conflict_resolutions_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conflict_resolutions" ADD CONSTRAINT "conflict_resolutions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conflict_resolutions_repo_created_idx" ON "conflict_resolutions" USING btree ("repository_id","created_at");