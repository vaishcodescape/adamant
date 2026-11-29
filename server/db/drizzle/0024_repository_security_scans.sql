CREATE TABLE "repository_security_scans" (
	"repository_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"scanned_sha" text,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_security_scans_status_check" CHECK ("repository_security_scans"."status" in ('queued', 'running', 'complete', 'incomplete', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "repository_security_scans" ADD CONSTRAINT "repository_security_scans_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;