import { repositorySecurityScans, type Db } from '../db/client.ts'

export type RepositoryScanStatus = 'queued' | 'running' | 'complete' | 'incomplete' | 'skipped'

export interface RepositoryScanUpdate {
  readonly repositoryId: string
  readonly status: RepositoryScanStatus
  readonly scannedSha?: string | null
  readonly error?: string | null
}

/** Upserts the one scan row a repository shows. A terminal status records when it finished. */
export async function markRepositoryScan(db: Db, update: RepositoryScanUpdate): Promise<void> {
  const now = new Date()
  const terminal =
    update.status === 'complete' || update.status === 'incomplete' || update.status === 'skipped'
  const scannedSha = update.scannedSha ?? null
  const error = update.error ?? null
  await db
    .insert(repositorySecurityScans)
    .values({
      repositoryId: update.repositoryId,
      status: update.status,
      scannedSha,
      error,
      startedAt: update.status === 'running' ? now : null,
      finishedAt: terminal ? now : null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: repositorySecurityScans.repositoryId,
      set: {
        status: update.status,
        scannedSha,
        error,
        ...(update.status === 'running' ? { startedAt: now, finishedAt: null } : {}),
        ...(terminal ? { finishedAt: now } : {}),
        updatedAt: now,
      },
    })
}

/** How long a scan that could not finish (a token GitHub refused, an OSV outage) stands. */
export const INCOMPLETE_SCAN_RETRY_MS = 10 * 60 * 1000

/**
 * True while a scan is in flight, or finished recently enough that a read should not ask again.
 * An incomplete scan is fresh only for `incompleteStaleMs`: it stood for the whole stale window
 * like a complete one, so a single failed attempt kept its error on the panel until the nightly
 * scan, with nothing to retry it.
 */
export function scanIsFresh(
  row: { status: string; finishedAt: Date | null } | undefined,
  now: number,
  staleMs: number,
  incompleteStaleMs = Math.min(staleMs, INCOMPLETE_SCAN_RETRY_MS),
): boolean {
  if (!row) return false
  if (row.status === 'queued' || row.status === 'running') return true
  if (row.status !== 'complete' && row.status !== 'incomplete') return false
  const window = row.status === 'incomplete' ? incompleteStaleMs : staleMs
  return row.finishedAt !== null && now - row.finishedAt.getTime() < window
}
