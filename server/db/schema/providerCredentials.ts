import { sql } from 'drizzle-orm'
import { check, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

import { users } from './users.ts'

/**
 * A provider credential a user connected in the desktop app, so the heals the worker runs for
 * them use their own subscription, not anything set up on the server. Cursor is its API key;
 * Codex is the access token and account id of the person's Codex CLI login (never its refresh
 * token, so the server can never rotate the login on their computer); Claude is a token the
 * person made with `claude setup-token`.
 *
 * `sealed` is the credential encrypted with AES-256-GCM under ADAMANT_CREDENTIALS_KEY; the
 * database never holds it in the clear. `hint` and `email` are safe to show.
 */
export const providerCredentials = pgTable(
  'provider_credentials',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    provider: text('provider').notNull(),

    sealed: text('sealed').notNull(),

    hint: text('hint').notNull(),

    email: text('email'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    check(
      'provider_credentials_provider_check',
      sql`${table.provider} in ('cursor', 'codex', 'claude')`,
    ),
  ],
)
