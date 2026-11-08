import { bigint, pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from './users.ts'

/**
 * Which repositories GitHub said a user could access, the last time they signed
 * in. Only the list is kept, never the token that read it. Keyed on GitHub's
 * repository id so a repository the App is added to later is already covered.
 * A row stops counting once `syncedAt` is 7 days old.
 */
export const userRepositoryAccess = pgTable(
  'user_repository_access',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }).notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.githubRepoId] })],
)
