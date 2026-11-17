CREATE TABLE "security_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"package_name" text NOT NULL,
	"installed_version" text NOT NULL,
	"advisory_id" text NOT NULL,
	"cve_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"severity" text NOT NULL,
	"fixed_version" text,
	"summary" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"run_id" uuid,
	"scanned_sha" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_findings_status_check" CHECK ("security_findings"."status" in ('open', 'fixing', 'fixed', 'ignored')),
	CONSTRAINT "security_findings_severity_check" CHECK ("security_findings"."severity" in ('critical', 'high', 'moderate', 'low'))
);
--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "security_findings_repo_pkg_advisory_uidx" ON "security_findings" USING btree ("repository_id","package_name","advisory_id");--> statement-breakpoint
CREATE INDEX "security_findings_repo_status_idx" ON "security_findings" USING btree ("repository_id","status");--> statement-breakpoint
CREATE INDEX "security_findings_repo_last_seen_idx" ON "security_findings" USING btree ("repository_id","last_seen_at");