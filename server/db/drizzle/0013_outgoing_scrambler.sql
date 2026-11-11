CREATE TABLE "repository_heal_settings" (
	"repository_id" uuid PRIMARY KEY NOT NULL,
	"automatic" boolean DEFAULT true NOT NULL,
	"model_settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "repository_heal_settings" ADD CONSTRAINT "repository_heal_settings_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;