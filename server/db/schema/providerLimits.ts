import { pgTable, text, timestamp, check } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

/**
 * A usage or rate limit a heal provider reported, kept until it resets. One row per provider, so
 * every worker skips a limited provider and the app can say when it comes back. The reason is the
 * provider's own sentence, redacted; it never holds a credential.
 */
export const providerLimits = pgTable(
  'provider_limits',
  {
    provider: text('provider').primaryKey(),
    limitedUntil: timestamp('limited_until', { withTimezone: true }).notNull(),
    reason: text('reason').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'provider_limits_provider_check',
      sql`${table.provider} in ('codex', 'claude', 'cursor')`,
    ),
  ],
)
