ALTER TABLE "security_findings" DROP CONSTRAINT "security_findings_status_check";--> statement-breakpoint
ALTER TABLE "security_findings" ADD COLUMN "cwe_id" text;--> statement-breakpoint
ALTER TABLE "security_findings" ADD COLUMN "reproduced" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "security_findings" ADD COLUMN "oracle_status" text;--> statement-breakpoint
CREATE INDEX "security_findings_cwe_idx" ON "security_findings" USING btree ("repository_id","cwe_id") WHERE "security_findings"."cwe_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_oracle_status_check" CHECK ("security_findings"."oracle_status" is null or "security_findings"."oracle_status" in ('pending', 'passed', 'failed', 'inconclusive'));--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_status_check" CHECK ("security_findings"."status" in ('open', 'fixing', 'fixed', 'ignored', 'scanner_error', 'reproduced'));