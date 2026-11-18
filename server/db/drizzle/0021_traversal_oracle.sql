ALTER TABLE "security_findings" ADD COLUMN "cwe_id" text;--  > statement-breakpoint
ALTER TABLE "security_findings" ADD COLUMN "reproduced" boolean DEFAULT false NOT NULL;--  > statement-breakpoint
ALTER TABLE "security_findings" ADD COLUMN "oracle_status" text;--  > statement-breakpoint
ALTER TABLE "security_findings" DROP CONSTRAINT IF EXISTS "security_findings_status_check";--  > statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_status_check" CHECK ("security_findings"."status" in ('open', 'fixing', 'fixed', 'ignored', 'scanner_error', 'reproduced'));--  > statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_oracle_status_check" CHECK ("security_findings"."oracle_status" is null or "security_findings"."oracle_status" in ('pending', 'passed', 'failed', 'inconclusive'));--  > statement-breakpoint
CREATE INDEX IF NOT EXISTS "security_findings_cwe_idx" ON "security_findings" ("repository_id", "cwe_id") WHERE "cwe_id" IS NOT NULL;
