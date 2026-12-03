import { sql, type SQL } from 'drizzle-orm'
import { runs } from '../../db/client.ts'

/**
 * Whether a run counts toward its repository's daily heal limit: one still under way, or one
 * that reached the repair step. A run that ended before it, with no failure at the commit, a
 * failed step that cannot be re-run (a deploy that needs secrets), or a failure that did not
 * reproduce, asked no model for anything. It used to count: a repository whose deploy job
 * needed a secret spent a heal on every push and ran out for the day without one repair.
 */
export const countsTowardHealLimit: SQL = sql`(
  ${runs.status} not in ('failed', 'report_only', 'aborted', 'succeeded')
  or exists (
    select 1 from audit_events counted
    where counted.run_id = ${runs.id} and counted.event_type = 'run.patching'
  )
)`
