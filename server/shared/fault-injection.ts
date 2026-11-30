import { redactText } from './redact.ts'

/**
 * Closed set of lifecycle checkpoints permitted for deterministic E7 fault injection.
 * Arbitrary checkpoint strings are rejected at registration time.
 */
export const FAULT_CHECKPOINTS = [
  'job.enqueue.before',
  'job.enqueue.after',
  'coordinator.claim.after',
  'coordinator.reclaim.before',
  'worker.lease.acquired',
  'worker.heartbeat.renew',
  'repair.retrieve.before',
  'repair.generate.before',
  'repair.generate.after',
  'repair.patch.apply',
  'validation.repro.before',
  'validation.sandbox.before',
  'validation.sandbox.after',
  'validation.sandbox.persist',
  'git.commit.before',
  'git.push.before',
  'git.push.after',
  'github.pr.find',
  'github.pr.open',
  'github.pr.merge',
  'github.api.request',
  'db.query',
  'db.transaction',
  'webhook.delivery.before',
  'webhook.run.enqueue',
  'cancel.checkpoint',
] as const

export type FaultCheckpoint = (typeof FAULT_CHECKPOINTS)[number]

const CHECKPOINT_SET: ReadonlySet<string> = new Set(FAULT_CHECKPOINTS)

export const MAX_BOUNDED_FIRES = 20
export const MAX_BOUNDED_NTH = 100
export const MAX_FAULT_RULES = 50
const MAX_RECORD_DETAIL_CHARS = 300

export type FaultTrigger =
  | { readonly kind: 'once' }
  | { readonly kind: 'nth'; readonly atCall: number }
  | { readonly kind: 'every_up_to'; readonly maxFires: number }

export interface FaultContext {
  readonly runId?: string | undefined
  readonly attempt?: number | undefined
  readonly operation?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export type FaultAction =
  | {
      readonly kind: 'throw'
      readonly error: (ctx: FaultContext) => Error
      readonly label?: string
    }
  | {
      readonly kind: 'effect_then_throw'
      readonly effect: (ctx: FaultContext) => Promise<void> | void
      readonly error: (ctx: FaultContext) => Error
      readonly label?: string
    }
  | {
      readonly kind: 'effect'
      readonly effect: (ctx: FaultContext) => Promise<void> | void
      readonly label?: string
    }
  | { readonly kind: 'delay'; readonly delayMs: number; readonly label?: string }

export interface FaultRule {
  readonly id?: string | undefined
  readonly checkpoint: FaultCheckpoint
  readonly trigger: FaultTrigger
  readonly runId?: string | undefined
  readonly attempt?: number | undefined
  readonly operation?: string | undefined
  readonly action: FaultAction
}

export interface FaultInjectionRecord {
  readonly seq: number
  readonly ruleId: string
  readonly checkpoint: FaultCheckpoint
  readonly callIndex: number
  readonly matchCount: number
  readonly runId: string | null
  readonly attempt: number | null
  readonly operation: string | null
  readonly outcome: 'fired' | 'skipped'
  readonly actionKind: FaultAction['kind']
  readonly detail: string
  readonly recordedAt: string
}

export interface FaultInjectorSummary {
  readonly evaluated: number
  readonly fired: number
  readonly skipped: number
  readonly byCheckpoint: Readonly<
    Record<string, { readonly fired: number; readonly skipped: number }>
  >
}

export interface FaultInjector {
  readonly enabled: boolean
  check(checkpoint: FaultCheckpoint, ctx?: FaultContext): Promise<void>
  records(): readonly FaultInjectionRecord[]
  summary(): FaultInjectorSummary
  reset(): void
}

export class FaultInjectionActivationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FaultInjectionActivationError'
  }
}

export class FaultRuleValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FaultRuleValidationError'
  }
}

/** True only when executing inside an explicitly authorized test context. */
export function isFaultInjectionTestEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.NODE_ENV === 'production' && env.ADAMANT_ALLOW_FAULT_INJECTION !== '1') {
    return false
  }
  return (
    env.ADAMANT_ALLOW_FAULT_INJECTION === '1' ||
    env.NODE_ENV === 'test' ||
    env.NODE_TEST_CONTEXT !== undefined ||
    env.VITEST !== undefined
  )
}

function validateRule(rule: FaultRule, index: number): void {
  if (!CHECKPOINT_SET.has(rule.checkpoint)) {
    throw new FaultRuleValidationError(
      `Unregistered fault injection checkpoint: ${String(rule.checkpoint)}`,
    )
  }
  const t = rule.trigger
  if (t.kind === 'nth') {
    if (!Number.isInteger(t.atCall) || t.atCall < 1 || t.atCall > MAX_BOUNDED_NTH) {
      throw new FaultRuleValidationError(
        `Fault rule #${index} nth trigger atCall must be an integer in [1, ${MAX_BOUNDED_NTH}]`,
      )
    }
  } else if (t.kind === 'every_up_to') {
    if (!Number.isInteger(t.maxFires) || t.maxFires < 1 || t.maxFires > MAX_BOUNDED_FIRES) {
      throw new FaultRuleValidationError(
        `Fault rule #${index} maxFires must be an integer in [1, ${MAX_BOUNDED_FIRES}]`,
      )
    }
  }
  if (rule.action.kind === 'delay') {
    if (
      !Number.isFinite(rule.action.delayMs) ||
      rule.action.delayMs < 0 ||
      rule.action.delayMs > 60_000
    ) {
      throw new FaultRuleValidationError(`Fault rule #${index} delayMs must be within [0, 60000]`)
    }
  }
}

function ruleMatchesContext(rule: FaultRule, ctx: FaultContext): boolean {
  if (rule.runId !== undefined && ctx.runId !== rule.runId) return false
  if (rule.attempt !== undefined && ctx.attempt !== rule.attempt) return false
  if (rule.operation !== undefined && ctx.operation !== rule.operation) return false
  return true
}

function shouldFire(trigger: FaultTrigger, matchCount: number, firedCount: number): boolean {
  switch (trigger.kind) {
    case 'once':
      return firedCount === 0
    case 'nth':
      return matchCount === trigger.atCall && firedCount === 0
    case 'every_up_to':
      return firedCount < trigger.maxFires
  }
}

export const NOOP_FAULT_INJECTOR: FaultInjector = {
  enabled: false,
  async check() {
    // Zero-op in production.
  },
  records() {
    return []
  },
  summary() {
    return { evaluated: 0, fired: 0, skipped: 0, byCheckpoint: {} }
  },
  reset() {},
}

export function resolveFaultInjector(candidate?: FaultInjector): FaultInjector {
  if (!candidate || !candidate.enabled) return NOOP_FAULT_INJECTOR
  return candidate
}

export interface CreateFaultInjectorOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => Date
  readonly sleep?: (ms: number) => Promise<void>
}

/**
 * Constructs a deterministic, strictly bounded, test-only fault injector.
 * Refuses activation outside test environments unless ADAMANT_ALLOW_FAULT_INJECTION === '1'.
 */
export function createTestFaultInjector(
  rules: readonly FaultRule[],
  options: CreateFaultInjectorOptions = {},
): FaultInjector {
  const env = options.env ?? process.env
  if (!isFaultInjectionTestEnvironment(env)) {
    throw new FaultInjectionActivationError(
      'Refusing to enable fault injection outside a verified test environment.',
    )
  }
  if (rules.length > MAX_FAULT_RULES) {
    throw new FaultRuleValidationError(
      `Too many fault injection rules (${rules.length}); cap is ${MAX_FAULT_RULES}.`,
    )
  }

  const normalizedRules = rules.map((rule, index) => {
    validateRule(rule, index)
    return {
      ruleId: rule.id ?? `fault-${index + 1}`,
      rule,
      matchCount: 0,
      firedCount: 0,
    }
  })

  const getNow = options.now ?? (() => new Date())
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        timer.unref?.()
      }))
  const checkpointCalls = new Map<FaultCheckpoint, number>()
  const log: FaultInjectionRecord[] = []

  return {
    enabled: true,

    async check(checkpoint, ctx = {}) {
      if (!CHECKPOINT_SET.has(checkpoint)) {
        throw new FaultRuleValidationError(
          `Unknown fault injection checkpoint evaluated: ${String(checkpoint)}`,
        )
      }
      const callIndex = (checkpointCalls.get(checkpoint) ?? 0) + 1
      checkpointCalls.set(checkpoint, callIndex)

      for (const entry of normalizedRules) {
        if (entry.rule.checkpoint !== checkpoint) continue
        if (!ruleMatchesContext(entry.rule, ctx)) continue

        entry.matchCount += 1
        const willFire = shouldFire(entry.rule.trigger, entry.matchCount, entry.firedCount)
        const baseRecord = {
          seq: log.length + 1,
          ruleId: entry.ruleId,
          checkpoint,
          callIndex,
          matchCount: entry.matchCount,
          runId: ctx.runId ?? null,
          attempt: ctx.attempt ?? null,
          operation: ctx.operation ?? null,
          actionKind: entry.rule.action.kind,
          recordedAt: getNow().toISOString(),
        }

        if (!willFire) {
          log.push({
            ...baseRecord,
            outcome: 'skipped',
            detail: redactText(entry.rule.action.label ?? 'trigger not armed for this call').slice(
              0,
              MAX_RECORD_DETAIL_CHARS,
            ),
          })
          continue
        }

        entry.firedCount += 1
        const action = entry.rule.action

        if (action.kind === 'delay') {
          log.push({
            ...baseRecord,
            outcome: 'fired',
            detail: redactText(action.label ?? `delayed ${action.delayMs}ms`).slice(
              0,
              MAX_RECORD_DETAIL_CHARS,
            ),
          })
          await sleep(action.delayMs)
          continue
        }

        if (action.kind === 'effect') {
          log.push({
            ...baseRecord,
            outcome: 'fired',
            detail: redactText(action.label ?? 'side effect executed').slice(
              0,
              MAX_RECORD_DETAIL_CHARS,
            ),
          })
          await action.effect(ctx)
          continue
        }

        if (action.kind === 'effect_then_throw') {
          await action.effect(ctx)
          const err = action.error(ctx)
          log.push({
            ...baseRecord,
            outcome: 'fired',
            detail: redactText(action.label ?? err.message).slice(0, MAX_RECORD_DETAIL_CHARS),
          })
          throw err
        }

        const err = action.error(ctx)
        log.push({
          ...baseRecord,
          outcome: 'fired',
          detail: redactText(action.label ?? err.message).slice(0, MAX_RECORD_DETAIL_CHARS),
        })
        throw err
      }
    },

    records() {
      return log.map((item) => ({ ...item }))
    },

    summary() {
      let fired = 0
      let skipped = 0
      const byCheckpoint: Record<string, { fired: number; skipped: number }> = {}
      for (const item of log) {
        const bucket = (byCheckpoint[item.checkpoint] ??= { fired: 0, skipped: 0 })
        if (item.outcome === 'fired') {
          fired += 1
          bucket.fired += 1
        } else {
          skipped += 1
          bucket.skipped += 1
        }
      }
      return {
        evaluated: log.length,
        fired,
        skipped,
        byCheckpoint,
      }
    },

    reset() {
      checkpointCalls.clear()
      log.length = 0
      for (const entry of normalizedRules) {
        entry.matchCount = 0
        entry.firedCount = 0
      }
    },
  }
}
