-- Until now a repository without a row healed automatically. Write that down before the default
-- turns off, so only repositories connected from now on start with healing off.
INSERT INTO "repository_heal_settings" ("repository_id", "automatic") SELECT "id", true FROM "repositories" ON CONFLICT ("repository_id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "repository_heal_settings" ALTER COLUMN "automatic" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "repository_heal_settings" ADD COLUMN "max_heals_per_day" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_heal_settings" ADD CONSTRAINT "repository_heal_settings_max_heals_check" CHECK ("repository_heal_settings"."max_heals_per_day" between 1 and 20);