CREATE SCHEMA "orchestrator";
--> statement-breakpoint
CREATE TABLE "orchestrator"."dependencies" (
	"task_id" uuid NOT NULL,
	"dependency_id" uuid NOT NULL,
	CONSTRAINT "dependencies_task_id_dependency_id_pk" PRIMARY KEY("task_id","dependency_id")
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."events" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "orchestrator"."events_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" uuid NOT NULL,
	"task_id" uuid,
	"type" text NOT NULL,
	"at" bigint NOT NULL,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."hosts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."messages" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "orchestrator"."messages_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" uuid NOT NULL,
	"sender" uuid NOT NULL,
	"recipient" uuid NOT NULL,
	"body" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host_id" uuid NOT NULL,
	"path" text NOT NULL,
	"max_agents" integer DEFAULT 2 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	CONSTRAINT "orchestration_repository_limit" CHECK ("orchestrator"."repositories"."max_agents" between 1 and 16)
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prompt" text NOT NULL,
	"harness" text NOT NULL,
	"status" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"available_at" bigint DEFAULT 0 NOT NULL,
	"output" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orchestration_task_status" CHECK ("orchestrator"."tasks"."status" in ('waiting','queued','running','succeeded','failed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "orchestrator"."workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"base_sha" text NOT NULL,
	"status" text NOT NULL,
	"request_key" text NOT NULL,
	"specification" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orchestration_workflow_status" CHECK ("orchestrator"."workflows"."status" in ('running','succeeded','failed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "neon_accounts" (
	"subject" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "neon_accounts_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "neon_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orchestrator"."dependencies" ADD CONSTRAINT "dependencies_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "orchestrator"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."dependencies" ADD CONSTRAINT "dependencies_dependency_id_tasks_id_fk" FOREIGN KEY ("dependency_id") REFERENCES "orchestrator"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."events" ADD CONSTRAINT "events_run_id_workflows_id_fk" FOREIGN KEY ("run_id") REFERENCES "orchestrator"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."events" ADD CONSTRAINT "events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "orchestrator"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."hosts" ADD CONSTRAINT "hosts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."messages" ADD CONSTRAINT "messages_run_id_workflows_id_fk" FOREIGN KEY ("run_id") REFERENCES "orchestrator"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."messages" ADD CONSTRAINT "messages_sender_tasks_id_fk" FOREIGN KEY ("sender") REFERENCES "orchestrator"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."messages" ADD CONSTRAINT "messages_recipient_tasks_id_fk" FOREIGN KEY ("recipient") REFERENCES "orchestrator"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."repositories" ADD CONSTRAINT "repositories_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "orchestrator"."hosts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."tasks" ADD CONSTRAINT "tasks_run_id_workflows_id_fk" FOREIGN KEY ("run_id") REFERENCES "orchestrator"."workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orchestrator"."workflows" ADD CONSTRAINT "workflows_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "orchestrator"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neon_accounts" ADD CONSTRAINT "neon_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neon_profiles" ADD CONSTRAINT "neon_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orchestration_event_workflow" ON "orchestrator"."events" USING btree ("run_id","sequence");--> statement-breakpoint
CREATE INDEX "orchestration_message_recipient" ON "orchestrator"."messages" USING btree ("recipient","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "orchestration_repository_path" ON "orchestrator"."repositories" USING btree ("host_id","path");--> statement-breakpoint
CREATE UNIQUE INDEX "orchestration_task_name" ON "orchestrator"."tasks" USING btree ("run_id","name");--> statement-breakpoint
CREATE INDEX "orchestration_task_claim" ON "orchestrator"."tasks" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "orchestration_task_run" ON "orchestrator"."tasks" USING btree ("run_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "orchestration_workflow_request" ON "orchestrator"."workflows" USING btree ("repository_id","request_key");