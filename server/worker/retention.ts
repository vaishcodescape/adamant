import { sql } from 'drizzle-orm'
import { type Db } from '../db/client.ts'

const DEFAULT_RETENTION_DAYS = 90
const BATCH_SIZE = 1_000
/** A day's cap, so a large backlog is worked off over several nights, not one long lock. */
const MAX_BATCHES = 200

export function readRetentionDays(env = process.env): number {
  const days = Number(env.ADAMANT_RETENTION_DAYS)
  return Number.isFinite(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS
}

/** Everything here can hold a customer's code, logs or activity. */
const EXPIRING = [
  { table: 'webhook_deliveries', column: 'received_at' },
  { table: 'audit_events', column: 'created_at' },
  { table: 'tool_invocations', column: 'created_at' },
  { table: 'patch_attempts', column: 'started_at' },
  { table: 'triage_results', column: 'created_at' },
] as const

const CHECKPOINT_TABLES = ['checkpoint_writes', 'checkpoint_blobs', 'checkpoints'] as const

const affected = (result: unknown) => (result as { rowCount?: number | null }).rowCount ?? 0

/**
 * Deletes history past the retention window, in batches so nothing holds a long
 * lock. `sandbox_results` and `pr_publications` stay: they hold no code, and
 * are the record of what was merged and why. Returns rows deleted per table.
 */
export async function purgeExpiredData(
  db: Pick<Db, 'execute'>,
  retentionDays: number,
  now: () => number = Date.now,
): Promise<Record<string, number>> {
  const cutoff = new Date(now() - retentionDays * 24 * 60 * 60_000).toISOString()
  const deleted: Record<string, number> = {}

  for (const { table, column } of EXPIRING) {
    deleted[table] = 0
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const result = await db.execute(sql`
        delete from ${sql.identifier(table)} where id in (
          select id from ${sql.identifier(table)}
          where ${sql.identifier(column)} < ${cutoff}::timestamptz
          limit ${BATCH_SIZE}
        )`)
      const count = affected(result)
      deleted[table] += count
      if (count < BATCH_SIZE) break
    }
  }

  // Graph checkpoints carry the whole run state, with source and patches. A run
  // still in progress or waiting on a review keeps its own.
  deleted.checkpoints = 0
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const threads = await db.execute(sql`
      select distinct c.thread_id from checkpoints c
      join runs r on r.id::text = c.thread_id
      where r.status not in ('queued', 'running', 'awaiting_hitl', 'publishing')
        and r.updated_at < ${cutoff}::timestamptz
      limit ${BATCH_SIZE}`)
    const ids = (threads as unknown as { rows: { thread_id: string }[] }).rows.map(
      (row) => row.thread_id,
    )
    if (ids.length === 0) break
    const list = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )
    for (const table of CHECKPOINT_TABLES) {
      await db.execute(sql`delete from ${sql.identifier(table)} where thread_id in (${list})`)
    }
    deleted.checkpoints += ids.length
    if (ids.length < BATCH_SIZE) break
  }

  return deleted
}
