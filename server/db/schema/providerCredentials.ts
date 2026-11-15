import { sql } from 'drizzle-orm'
import { check, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

import { users } from './users.ts'

/**
 * A provider credential a user set in the desktop app, so the heals the worker runs for them use
 * their own account. Only Cursor today: it runs on an API key, never on a login left on a machine.
 *
 * `sealed` is the key encrypted with AES-256-GCM under ADAMANT_CREDENTIALS_KEY; the database
 * never holds it in the clear. `hint` is its last four characters and `email` the account Cursor
 * said it belongs to, both safe to show.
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
    check('provider_credentials_provider_check', sql`${table.provider} in ('cursor')`),
  ],
)
