import {
  type CodeVulnerabilityRepair,
  type ConflictRepair,
  type HealModelSettings,
  type VulnerabilityRepair,
} from '@adamant/contract'
import { sql } from 'drizzle-orm'
import { runMigrations } from 'graphile-worker'
import { type Db } from '../../db/client.ts'

type Executor = Pick<Db, 'execute'>

/** Installs Graphile Worker's `graphile_worker` schema and functions idempotently. */
export async function ensureJobQueueSchema(connectionString: string): Promise<void> {
  await runMigrations({ connectionString })
}

export const GITHUB_SYNC_TASK = 'sync_github'
// The key coalesces pending requests, while the queue prevents concurrent syncs
// from taking every worker slot.
export const GITHUB_SYNC_JOB = {
  queueName: GITHUB_SYNC_TASK,
  jobKey: GITHUB_SYNC_TASK,
  jobKeyMode: 'preserve_run_at',
  maxAttempts: 1,
} as const

/** Asks the worker to read installations and red builds before the next scheduled sync. */
export async function enqueueGithubSync(executor: Executor): Promise<void> {
  await executor.execute(sql`select graphile_worker.add_job(
    ${GITHUB_SYNC_TASK}, '{}'::json, queue_name := ${GITHUB_SYNC_JOB.queueName},
    job_key := ${GITHUB_SYNC_JOB.jobKey}, job_key_mode := ${GITHUB_SYNC_JOB.jobKeyMode},
    max_attempts := ${GITHUB_SYNC_JOB.maxAttempts}::int
  )`)
}

/** Runs `run` at most once per `everyMs`; calls in between return at once. */
export function throttle(
  run: () => Promise<void>,
  everyMs: number,
  now: () => number = Date.now,
): () => Promise<void> {
  let last = Number.NEGATIVE_INFINITY
  return async () => {
    const at = now()
    if (at - last < everyMs) return
    last = at
    await run()
  }
}

/**
 * Queues the heal for a run. Call it inside the transaction that inserted the
 * run, so a run row never exists without its job.
 *
 * The payload is bound as one `::json` parameter. `json_build_object('runId',
 * $1)` cannot infer a type for `$1` (Postgres 42P18), which failed every insert.
 */
export async function enqueueGraphStep(
  executor: Executor,
  runId: string,
  modelSettings?: HealModelSettings,
  conflictRepair?: ConflictRepair,
  vulnerabilityRepair?: VulnerabilityRepair,
  upgradeDiff?: string,
  codeVulnerabilityRepair?: CodeVulnerabilityRepair,
  correlationId?: string,
): Promise<void> {
  await executor.execute(sql`select graphile_worker.add_job(
    'graph_step', ${JSON.stringify({
      runId,
      ...(modelSettings ? { modelSettings } : {}),
      ...(conflictRepair ? { conflictRepair } : {}),
      ...(vulnerabilityRepair ? { vulnerabilityRepair } : {}),
      ...(upgradeDiff ? { upgradeDiff } : {}),
      ...(codeVulnerabilityRepair ? { codeVulnerabilityRepair } : {}),
      ...(correlationId ? { correlationId } : {}),
    })}::json,
    job_key := ${runId}, max_attempts := 3
  )`)
}

/**
 * Asks the worker to read GitHub for a merge-conflict request and queue its heal. The API holds
 * no installation token, so the branch heads are read there. Call it inside the transaction that
 * inserted the request, so a request never waits on a job that does not exist.
 */
export async function enqueueConflictRequest(executor: Executor, requestId: string): Promise<void> {
  await executor.execute(sql`select graphile_worker.add_job(
    'conflict_request', ${JSON.stringify({ requestId })}::json,
    job_key := ${'conflict_request:' + requestId}, max_attempts := 1
  )`)
}

/**
 * Enqueues the dedicated HITL merge job for a run. Call it inside the same
 * transaction that upserts the approvals row, so an approval never exists
 * without a job to act on it.
 *
 * Uses `job_key := 'hitl_merge:' + runId` so only one merge job is ever queued for a run.
 * A duplicate enqueue (e.g. from an approvals upsert race) is absorbed.
 */
export async function enqueueHitlMerge(executor: Executor, runId: string): Promise<void> {
  await executor.execute(sql`select graphile_worker.add_job(
    'hitl_merge', ${JSON.stringify({ runId })}::json,
    job_key := ${'hitl_merge:' + runId}, max_attempts := 5
  )`)
}
