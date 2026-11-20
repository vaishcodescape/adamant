import { and, eq } from 'drizzle-orm'
import { repositoryHealSettings, runs, type Db } from '../../db/client.ts'

/**
 * Why `createQueuedRun` gave back no run. It refuses without saying why, and each reason is the
 * repository's state, not a server fault, so callers answer for it instead of with a 500.
 */
export type QueueRefusal =
  /** That trigger already has its heal (a second click, or the sync got there first). */
  | { readonly kind: 'existing'; readonly runId: string; readonly status: string }
  | { readonly kind: 'healing_off' }
  | { readonly kind: 'daily_limit' }

export async function explainQueueRefusal(
  db: Pick<Db, 'select'>,
  repositoryId: string,
  idempotencyKey: string,
): Promise<QueueRefusal> {
  const [existing] = await db
    .select({ id: runs.id, status: runs.status })
    .from(runs)
    .where(and(eq(runs.repositoryId, repositoryId), eq(runs.idempotencyKey, idempotencyKey)))
    .limit(1)
  if (existing) return { kind: 'existing', runId: existing.id, status: existing.status }

  const [policy] = await db
    .select({ automatic: repositoryHealSettings.automatic })
    .from(repositoryHealSettings)
    .where(eq(repositoryHealSettings.repositoryId, repositoryId))
    .limit(1)
  if (policy && !policy.automatic) return { kind: 'healing_off' }

  return { kind: 'daily_limit' }
}
