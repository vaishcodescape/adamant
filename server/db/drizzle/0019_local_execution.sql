-- Adds the execution column to runs so local desktop heals can be registered
-- without enqueuing a Graphile Worker job on the VPS.
-- Default is 'worker' for full backward compatibility with existing rows and callers.

ALTER TABLE "runs" ADD COLUMN "execution" text DEFAULT 'worker' NOT NULL;

ALTER TABLE "runs" ADD CONSTRAINT "runs_execution_check"
  CHECK ("runs"."execution" IN ('worker', 'local'));
