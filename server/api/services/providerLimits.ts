import { HealProviderSchema, type HealProvider } from '@adamant/contract'
import { gt, sql } from 'drizzle-orm'
import { redactText } from '../../agent/recorder.ts'
import { type ProviderLimitStore } from '../../agent/providers/limits.ts'
import { providerLimits, type Db } from '../../db/client.ts'

/**
 * Limits shared by every worker and read by the API for the heal catalogue. A later, longer
 * limit replaces an earlier one; a shorter one never cuts a known limit short.
 */
export function createPostgresLimitStore(db: Pick<Db, 'select' | 'insert'>): ProviderLimitStore {
  return {
    async active(now) {
      const rows = await db
        .select({ provider: providerLimits.provider, until: providerLimits.limitedUntil })
        .from(providerLimits)
        .where(gt(providerLimits.limitedUntil, now))
      const active = new Map<HealProvider, Date>()
      for (const row of rows) {
        const provider = HealProviderSchema.safeParse(row.provider)
        if (provider.success) active.set(provider.data, row.until)
      }
      return active
    },
    async record(provider, until, reason) {
      const text = redactText(reason).slice(0, 500)
      await db
        .insert(providerLimits)
        .values({ provider, limitedUntil: until, reason: text })
        .onConflictDoUpdate({
          target: providerLimits.provider,
          set: {
            limitedUntil: sql`greatest(${providerLimits.limitedUntil}, excluded.limited_until)`,
            reason: sql`excluded.reason`,
            updatedAt: sql`now()`,
          },
        })
    },
  }
}
