import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { repositories } from './github.ts'
import { runs } from './runs.ts'
import { users } from './users.ts'

/**
 * One request to resolve merge conflicts: a pull request, or two branches with none between them.
 * The API records it as `requested`; the worker reads GitHub (the API holds no installation token)
 * and either queues a conflict heal (`queued`, `run_id`) or says why not (`refused`, `reason`).
 * The sync records the conflicting pull requests it heals on its own, with no user.
 */
export const conflictResolutions = pgTable(
  'conflict_resolutions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'restrict' }),
    /** `manual` from POST /repositories/:id/conflicts/resolve; `automatic` from the sync. */
    trigger: text('trigger').notNull().default('manual'),
    /** Null when the sync started it, or the user was removed. */
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    prNumber: integer('pr_number'),
    sourceBranch: text('source_branch'),
    targetBranch: text('target_branch'),
    sourceSha: text('source_sha'),
    targetSha: text('target_sha'),
    status: text('status').notNull().default('requested'),
    reason: text('reason'),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('conflict_resolutions_repo_created_idx').on(table.repositoryId, table.createdAt),
    check(
      'conflict_resolutions_status_check',
      sql`${table.status} in ('requested', 'queued', 'refused')`,
    ),
    check('conflict_resolutions_trigger_check', sql`${table.trigger} in ('manual', 'automatic')`),
    check(
      'conflict_resolutions_reason_check',
      sql`${table.reason} is null or ${table.reason} in ('not_found', 'not_open', 'cross_repository', 'unsupported', 'no_conflict', 'checking', 'healing_off', 'daily_limit', 'unavailable')`,
    ),
    check(
      'conflict_resolutions_target_check',
      sql`${table.prNumber} is not null or (${table.sourceBranch} is not null and ${table.targetBranch} is not null)`,
    ),
  ],
)
