import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'

import { type Db } from '../../db/client.ts'
import { sessions, userIdentities, users } from '../../db/schema/index.ts'

/**
 * Removes one account and the model data Adamant kept for it: prompts and task output, provider
 * keys, checkpoints, patch text, and the audit of model turns. Repository rows and pull requests
 * stay, with the account detached, so a shared repository does not lose its history.
 *
 * Runs only after the caller has matched the GitHub login. A database without `execute` (the
 * in-memory auth fake) still drops the account row and its sessions.
 */
export async function deleteUserAccount(db: Db, userId: string): Promise<void> {
  const id = z.uuid().parse(userId)
  await db.transaction(async (tx) => {
    if (typeof tx.execute === 'function') {
      await tx.execute(sql`select set_config('adamant.delete_user_id', ${id}, true)`)
      await tx.execute(sql.raw(WIPE_LLM_DATA))
    }
    await tx.delete(sessions).where(eq(sessions.userId, id))
    await tx.delete(userIdentities).where(eq(userIdentities.userId, id))
    await tx.delete(users).where(eq(users.id, id))
  })
}

// The id arrives through set_config in this transaction, never by string pasting.
const WIPE_LLM_DATA = `
DO $body$
DECLARE
  uid uuid := current_setting('adamant.delete_user_id')::uuid;
BEGIN
  DELETE FROM orchestrator.events AS e
  USING orchestrator.workflows AS w
  JOIN orchestrator.repositories AS r ON r.id = w.repository_id
  JOIN orchestrator.hosts AS h ON h.id = r.host_id
  WHERE e.run_id = w.id AND h.user_id = uid;

  DELETE FROM orchestrator.messages AS m
  USING orchestrator.workflows AS w
  JOIN orchestrator.repositories AS r ON r.id = w.repository_id
  JOIN orchestrator.hosts AS h ON h.id = r.host_id
  WHERE m.run_id = w.id AND h.user_id = uid;

  DELETE FROM orchestrator.dependencies AS d
  USING orchestrator.tasks AS t
  JOIN orchestrator.workflows AS w ON w.id = t.run_id
  JOIN orchestrator.repositories AS r ON r.id = w.repository_id
  JOIN orchestrator.hosts AS h ON h.id = r.host_id
  WHERE (d.task_id = t.id OR d.dependency_id = t.id) AND h.user_id = uid;

  DELETE FROM orchestrator.tasks AS t
  USING orchestrator.workflows AS w
  JOIN orchestrator.repositories AS r ON r.id = w.repository_id
  JOIN orchestrator.hosts AS h ON h.id = r.host_id
  WHERE t.run_id = w.id AND h.user_id = uid;

  DELETE FROM orchestrator.workflows AS w
  USING orchestrator.repositories AS r
  JOIN orchestrator.hosts AS h ON h.id = r.host_id
  WHERE w.repository_id = r.id AND h.user_id = uid;

  DELETE FROM orchestrator.repositories AS r
  USING orchestrator.hosts AS h
  WHERE r.host_id = h.id AND h.user_id = uid;

  DELETE FROM orchestrator.hosts WHERE user_id = uid;

  IF to_regclass('graphile_worker.jobs') IS NOT NULL THEN
    PERFORM graphile_worker.remove_job(runs.id::text)
    FROM runs
    WHERE runs.created_by_user_id = uid;
  END IF;

  IF to_regclass('public.checkpoint_writes') IS NOT NULL THEN
    DELETE FROM checkpoint_writes
    WHERE thread_id IN (SELECT id::text FROM runs WHERE created_by_user_id = uid);
  END IF;
  IF to_regclass('public.checkpoint_blobs') IS NOT NULL THEN
    DELETE FROM checkpoint_blobs
    WHERE thread_id IN (SELECT id::text FROM runs WHERE created_by_user_id = uid);
  END IF;
  IF to_regclass('public.checkpoints') IS NOT NULL THEN
    DELETE FROM checkpoints
    WHERE thread_id IN (SELECT id::text FROM runs WHERE created_by_user_id = uid);
  END IF;

  DELETE FROM tool_invocations
  WHERE run_id IN (SELECT id FROM runs WHERE created_by_user_id = uid);
  DELETE FROM audit_events
  WHERE actor_user_id = uid
     OR run_id IN (SELECT id FROM runs WHERE created_by_user_id = uid);
  DELETE FROM patch_attempts
  WHERE run_id IN (SELECT id FROM runs WHERE created_by_user_id = uid);
  DELETE FROM triage_results
  WHERE run_id IN (SELECT id FROM runs WHERE created_by_user_id = uid);
  DELETE FROM approvals
  WHERE decision_id IN (SELECT id FROM hitl_decisions WHERE decided_by_user_id = uid);
  DELETE FROM hitl_decisions WHERE decided_by_user_id = uid;

  UPDATE runs
  SET untested_candidate = NULL,
      status = CASE WHEN status IN ('queued', 'running') THEN 'aborted' ELSE status END,
      lease_owner = NULL,
      lease_token = NULL,
      leased_until = NULL,
      heartbeat_at = NULL,
      updated_at = now(),
      version = version + 1
  WHERE created_by_user_id = uid;
END
$body$;
`
