CREATE TABLE "user_repository_access" (
	"user_id" uuid NOT NULL,
	"github_repo_id" bigint NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_repository_access_user_id_github_repo_id_pk" PRIMARY KEY("user_id","github_repo_id")
);
--> statement-breakpoint
ALTER TABLE "user_repository_access" ADD CONSTRAINT "user_repository_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;