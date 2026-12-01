import { type HealLimitPolicy, type HealModelChoice, type HealProvider } from '@adamant/contract'
import { type RepairProvider } from '../deps.ts'
import { type RunRecorder } from '../recorder.ts'
import {
  classifyProviderError,
  limitedUntil,
  MAX_LIMIT_WAIT_MS,
  PROVIDER_LABEL,
  ProviderLimitError,
  ProvidersLimitedError,
  ProvidersUnavailableError,
  type ProviderLimitStore,
} from './limits.ts'

/** One provider a piece of work may run on, in the order it is tried. */
export interface RouteStep<T> {
  readonly provider: HealProvider
  readonly model?: string | undefined
  readonly run: () => Promise<T>
  /** Called when the provider turned out unable to run here, to drop anything built for it. */
  readonly forget?: () => void
}

/**
 * Runs work on the first provider in `steps` that takes it.
 *
 * - A provider already known to be limited is skipped without being asked.
 * - A provider that reports a limit is recorded as limited until its reset, for every caller,
 *   and the next step is tried.
 * - A provider that cannot run here (no login, no CLI) is passed over for the next step.
 * - When no step took the work and a limit was why, `ProvidersLimitedError` names the earliest
 *   reset, for the caller to wait for. When none did and no limit was why, the error says what
 *   each provider lacked. Any other failure is the work's own and is thrown as it is.
 */
export async function runRoute<T>(
  steps: readonly RouteStep<T>[],
  input: {
    readonly limits: ProviderLimitStore
    readonly audit: (type: string, payload: Record<string, unknown>) => Promise<void>
    readonly now?: () => Date
  },
): Promise<T> {
  const clock = input.now ?? (() => new Date())
  const active = await input.limits.active(clock())
  const misses: string[] = []
  let unavailable = 0
  const primary = steps[0]?.provider
  let earliest: { provider: HealProvider; until: Date } | null = null
  const waitFor = (provider: HealProvider, until: Date): void => {
    if (earliest === null || until < earliest.until) earliest = { provider, until }
  }

  for (const [index, step] of steps.entries()) {
    const { provider } = step
    const limited = active.get(provider)
    if (limited !== undefined) {
      waitFor(provider, limited)
      misses.push(`${PROVIDER_LABEL[provider]} is limited until ${limited.toISOString()}.`)
      await input.audit('run.provider_skipped', { provider, limitedUntil: limited.toISOString() })
      continue
    }
    if (index > 0) {
      await input.audit('run.provider_switched', {
        from: primary,
        to: provider,
        ...(step.model ? { model: step.model } : {}),
      })
    }
    try {
      return await step.run()
    } catch (error) {
      const known = classifyProviderError(provider, error, clock())
      if (known === null) throw error
      misses.push(known.message)
      if (known instanceof ProviderLimitError) {
        const until = limitedUntil(known, clock())
        await input.limits.record(provider, until, known.message)
        await input.audit('run.provider_limited', {
          provider,
          resetsAt: known.resetsAt?.toISOString() ?? null,
          limitedUntil: until.toISOString(),
          quota: known.quota,
        })
        // An account out of credit does not come back by waiting.
        if (!known.quota) waitFor(provider, until)
        continue
      }
      step.forget?.()
      unavailable++
      await input.audit('run.provider_unavailable', { provider, reason: known.message })
    }
  }

  const reason = misses.join(' ') || 'No provider could take this work.'
  const wait = earliest as { provider: HealProvider; until: Date } | null
  if (wait !== null && wait.until.getTime() - clock().getTime() <= MAX_LIMIT_WAIT_MS) {
    throw new ProvidersLimitedError(wait.provider, wait.until, reason)
  }
  if (unavailable > 0 && unavailable === steps.length) throw new ProvidersUnavailableError(reason)
  throw new Error(reason)
}

export interface RouteCandidate {
  readonly choice: HealModelChoice
  /** Built the first time the route reaches it, so an unused fallback costs nothing. */
  readonly create: () => RepairProvider
}

/**
 * A heal's repair, routed across its choices. Each attempt starts again from the first, so a heal
 * that fell back returns to its own provider as soon as that one resets. Under `wait` the heal
 * keeps to its first choice and waits out a limit on it.
 */
export function createRoutedRepair(input: {
  readonly candidates: readonly RouteCandidate[]
  readonly onLimit: HealLimitPolicy
  readonly limits: ProviderLimitStore
  readonly recorder: RunRecorder
  readonly now?: () => Date
}): RepairProvider {
  const built = new Map<number, RepairProvider>()
  const candidates = input.onLimit === 'wait' ? input.candidates.slice(0, 1) : input.candidates
  if (candidates.length === 0) throw new Error('A heal needs at least one provider')
  return {
    repair(request) {
      return runRoute(
        candidates.map((candidate, index) => ({
          provider: candidate.choice.provider,
          model: candidate.choice.model,
          run: () => {
            let repair = built.get(index)
            if (repair === undefined) {
              repair = candidate.create()
              built.set(index, repair)
            }
            return repair.repair(request)
          },
          // A provider that lost its login is built again on the next attempt.
          forget: () => built.delete(index),
        })),
        {
          limits: input.limits,
          audit: (type, payload) => input.recorder.audit(type, payload),
          ...(input.now ? { now: input.now } : {}),
        },
      )
    },
  }
}
