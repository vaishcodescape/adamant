import { appendFile } from 'node:fs/promises'
import { type HealProvider } from '@adamant/contract'

/**
 * Where a host keeps the tokens its CLI runs reported, one JSON line per run. The desktop app sets
 * it, so a provider whose account keeps its usage out of reach (Cursor on an API key) still has a
 * reading of what Adamant spent on it. Unset, nothing is written.
 */
export const USAGE_LEDGER_ENV = 'ADAMANT_USAGE_LEDGER'

/** What one run reported spending. */
export interface CliUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/** A token count from a CLI's usage event: a positive finite number, else 0. */
export function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export interface UsageEntry extends CliUsage {
  /** Epoch milliseconds. */
  readonly at: number
  readonly provider: HealProvider
  readonly model: string
}

/** Never fails the run it records: a ledger that cannot be written is just a missed reading. */
export async function recordUsage(env: NodeJS.ProcessEnv, entry: UsageEntry): Promise<void> {
  const path = env[USAGE_LEDGER_ENV]
  if (!path) return
  await appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 }).catch(() => undefined)
}
