import { sql } from 'drizzle-orm'
import { type Db } from '../db/client.ts'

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
