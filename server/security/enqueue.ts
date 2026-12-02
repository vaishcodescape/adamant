import { eq, sql } from 'drizzle-orm'
import { repositorySecurityScans, type Db } from '../db/client.ts'
import { markRepositoryScan } from './scan-status.ts'

/**
 * Asks the worker to scan one repository now instead of at the nightly run. A scan already
 * waiting for the repository absorbs the request: the key keeps one job queued and
 * `preserve_run_at` stops repeat asks from pushing it back.
 */
export async function enqueueSecurityScan(
  executor: Pick<Db, 'execute'>,
  repositoryId: string,
): Promise<void> {
  await executor.execute(sql`select graphile_worker.add_job(
    'security_scan', ${JSON.stringify({ repositoryId })}::json,
    job_key := ${'security_scan:' + repositoryId}, job_key_mode := 'preserve_run_at', max_attempts := 1
  )`)
}

/**
 * A scan someone asked for: shown as queued, then queued. Shown first, so the panel polls until
 * the worker finishes it; marked after, a scan that finished first was overwritten as queued
 * and left the panel polling for good. Without the mark, the panel kept the old result on
 * screen after "Scan again". Keeps the commit the last scan read, which the panel still shows.
 */
export async function requestRepositoryScan(
  db: Pick<Db, 'execute' | 'select' | 'insert'>,
  repositoryId: string,
): Promise<void> {
  const [current] = await db
    .select({ scannedSha: repositorySecurityScans.scannedSha })
    .from(repositorySecurityScans)
    .where(eq(repositorySecurityScans.repositoryId, repositoryId))
    .limit(1)
  await markRepositoryScan(db as Db, {
    repositoryId,
    status: 'queued',
    scannedSha: current?.scannedSha ?? null,
  })
  await enqueueSecurityScan(db, repositoryId)
}
