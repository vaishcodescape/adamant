import {
  FailureCategorySchema,
  mapRawAuditEventToCanonical,
  type AuditEvent,
  type CanonicalLifecycleEventType,
  type CanonicalTimelineEntry,
  type FailureCategory,
  type FailureClassification,
  type GitPublicationTelemetry,
  type LeaseObservabilityEntry,
  type ObservabilityStage,
  type RunObservabilitySummary,
  type RunUsageSummary,
  type ValidationCompleteness,
  type ValidationTelemetrySummary,
} from '@adamant/contract'
import { normalizeCorrelationId } from '../../shared/correlation.ts'
import { REDACTED, redactTelemetryText } from '../../shared/redact.ts'
import { aggregateRunUsage } from './run-telemetry.ts'

const DEFAULT_MAX_TIMELINE_ENTRIES = 500
const TIMELINE_SUMMARY_MAX = 960

export interface ObservabilityAuditInput {
  readonly id: string
  readonly eventType: string
  readonly createdAt: Date | string
  readonly payload?: unknown
}

export interface ObservabilityRunSnapshot {
  readonly id?: string | undefined
  readonly status: string
  readonly createdAt: Date | string
  readonly startedAt?: Date | string | null | undefined
  readonly finishedAt?: Date | string | null | undefined
  readonly updatedAt?: Date | string | null | undefined
  readonly workerId?: string | null | undefined
  readonly recoveryCount?: number | null | undefined
  readonly prNumber?: number | null | undefined
  readonly prUrl?: string | null | undefined
  readonly prHeadSha?: string | null | undefined
  readonly failureReason?: string | null | undefined
  readonly correlationId?: string | null | undefined
}

export interface BuildCanonicalTimelineInput {
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly run?: ObservabilityRunSnapshot | undefined
  readonly correlationId?: string | null | undefined
  readonly maxEntries?: number | undefined
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

export function sanitizeCorrelationId(value: unknown): string | null {
  return normalizeCorrelationId(value)
}

export function scrubTelemetryText(
  value: string,
  maxLength = TIMELINE_SUMMARY_MAX,
  extraSecrets: readonly string[] = [],
): string {
  const redacted = redactTelemetryText(value, extraSecrets).replace(/\r\n/g, '\n').trim()
  if (redacted.length <= maxLength) return redacted
  return `${redacted.slice(0, Math.max(0, maxLength - 3))}...`
}

function normalizeTimestamp(
  value: Date | string | null | undefined,
  fallbackMs: number,
): { readonly iso: string; readonly ms: number } {
  if (value instanceof Date) {
    const ms = value.getTime()
    if (Number.isFinite(ms)) return { iso: value.toISOString(), ms }
  } else if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value)
    const ms = parsed.getTime()
    if (Number.isFinite(ms)) return { iso: parsed.toISOString(), ms }
  }
  return { iso: new Date(fallbackMs).toISOString(), ms: fallbackMs }
}

function pickNonEmptyString(
  payload: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const candidate = payload[key]
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim()
    }
  }
  return null
}

function extractAttemptNumber(payload: Readonly<Record<string, unknown>>): number | null {
  for (const key of ['attemptNumber', 'attempt', 'recoveryCount']) {
    const value = payload[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
      return value
    }
  }
  return null
}

function extractPayloadFailureCategory(
  canonicalType: CanonicalLifecycleEventType,
  payload: Readonly<Record<string, unknown>>,
): FailureCategory | null {
  const direct = FailureCategorySchema.safeParse(payload['failureCategory'])
  if (direct.success) return direct.data
  if (canonicalType === 'baseline.not_reproduced' || canonicalType === 'baseline.unfixable') {
    return 'reproduction'
  }
  if (canonicalType === 'repository.denied') return 'authorization'
  if (canonicalType === 'validation.failed' || canonicalType === 'validation.interrupted') {
    return 'validation'
  }
  if (canonicalType === 'pr.publication_failed') return 'github'
  if (canonicalType === 'git.remote_diverged') return 'git'
  if (canonicalType === 'run.cancelled') return 'cancellation'
  return null
}

function summarizeRecordedEvent(
  canonicalType: CanonicalLifecycleEventType,
  rawType: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  const parts: string[] = [
    rawType !== canonicalType ? `${canonicalType} (${rawType})` : canonicalType,
  ]

  const stage = pickNonEmptyString(payload, ['stage'])
  if (stage) parts.push(`stage=${stage}`)

  const verdict = pickNonEmptyString(payload, ['verdict'])
  if (verdict) parts.push(`verdict=${verdict}`)

  const transition = pickNonEmptyString(payload, ['transition'])
  if (transition) parts.push(`transition=${transition}`)

  const workerId = pickNonEmptyString(payload, ['workerId'])
  if (workerId) parts.push(`worker=${workerId}`)

  const prNumber = payload['prNumber']
  if (typeof prNumber === 'number' && Number.isInteger(prNumber) && prNumber > 0) {
    parts.push(`pr=#${prNumber}`)
  }

  const branch = pickNonEmptyString(payload, ['branch', 'branchName'])
  if (branch) parts.push(`branch=${branch}`)

  const detail = pickNonEmptyString(payload, ['summary', 'reason', 'error', 'message', 'detail'])
  if (detail) {
    parts.push(detail)
  }

  return scrubTelemetryText(parts.join(' · '))
}

interface SortableTimelineCandidate {
  readonly ms: number
  readonly priority: number
  readonly origIndex: number
  readonly entry: Omit<CanonicalTimelineEntry, 'sequence'>
}

function mapTerminalRunStatus(status: string): {
  readonly canonicalType: CanonicalLifecycleEventType
  readonly stage: ObservabilityStage
  readonly failureCategory: FailureCategory | null
} | null {
  switch (status) {
    case 'succeeded':
    case 'merged':
      return { canonicalType: 'pr.merged', stage: 'publication', failureCategory: null }
    case 'awaiting_review':
    case 'awaiting_hitl':
      return { canonicalType: 'pr.awaiting_review', stage: 'publication', failureCategory: null }
    case 'pr_opened':
      return { canonicalType: 'pr.opened', stage: 'publication', failureCategory: null }
    case 'stopped':
    case 'cancelled':
    case 'aborted':
      return {
        canonicalType: 'run.cancelled',
        stage: 'cancellation',
        failureCategory: 'cancellation',
      }
    case 'not_reproduced':
      return {
        canonicalType: 'baseline.not_reproduced',
        stage: 'reproduction',
        failureCategory: 'reproduction',
      }
    case 'unfixable':
      return {
        canonicalType: 'baseline.unfixable',
        stage: 'reproduction',
        failureCategory: 'reproduction',
      }
    case 'failed':
      return { canonicalType: 'run.failed', stage: 'failure', failureCategory: 'unclassified' }
    default:
      return null
  }
}

function buildInferredEntries(
  run: ObservabilityRunSnapshot,
  recordedTypes: ReadonlySet<CanonicalLifecycleEventType>,
  fallbackCorrelationId: string | null,
  baseIndex: number,
): SortableTimelineCandidate[] {
  const inferred: SortableTimelineCandidate[] = []
  const runCorr = sanitizeCorrelationId(run.correlationId) ?? fallbackCorrelationId
  const created = normalizeTimestamp(run.createdAt, 0)

  if (!recordedTypes.has('incident.received')) {
    inferred.push({
      ms: created.ms,
      priority: -1,
      origIndex: baseIndex,
      entry: {
        id: 'inferred:intake',
        occurredAt: created.iso,
        stage: 'intake',
        canonicalType: 'incident.received',
        rawType: 'inferred.intake',
        summary: scrubTelemetryText('Inferred run intake from persisted run creation timestamp.'),
        provenance: 'inferred_state',
        correlationId: runCorr,
        attemptNumber: null,
        failureCategory: null,
      },
    })
  }

  if (run.startedAt && !recordedTypes.has('lease.acquired')) {
    const started = normalizeTimestamp(run.startedAt, created.ms)
    const workerNote = run.workerId ? ` (worker=${run.workerId})` : ''
    inferred.push({
      ms: started.ms,
      priority: 0.5,
      origIndex: baseIndex + 1,
      entry: {
        id: 'inferred:started',
        occurredAt: started.iso,
        stage: 'lease',
        canonicalType: 'lease.acquired',
        rawType: 'inferred.started',
        summary: scrubTelemetryText(
          `Inferred worker execution start from run startedAt${workerNote}.`,
        ),
        provenance: 'inferred_state',
        correlationId: runCorr,
        attemptNumber: typeof run.recoveryCount === 'number' ? run.recoveryCount : null,
        failureCategory: null,
      },
    })
  }

  const terminal = mapTerminalRunStatus(run.status)
  if (terminal && !recordedTypes.has(terminal.canonicalType)) {
    const terminalTs = normalizeTimestamp(
      run.finishedAt ?? run.updatedAt ?? run.createdAt,
      created.ms,
    )
    const reasonSuffix = run.failureReason ? `: ${run.failureReason}` : ''
    const prSuffix =
      typeof run.prNumber === 'number' && run.prNumber > 0 ? ` (pr=#${run.prNumber})` : ''
    inferred.push({
      ms: terminalTs.ms,
      priority: 1,
      origIndex: baseIndex + 2,
      entry: {
        id: `inferred:terminal:${run.status}`,
        occurredAt: terminalTs.iso,
        stage: terminal.stage,
        canonicalType: terminal.canonicalType,
        rawType: `inferred.${run.status}`,
        summary: scrubTelemetryText(
          `Inferred state '${run.status}' from run record${prSuffix}${reasonSuffix}.`,
        ),
        provenance: 'inferred_state',
        correlationId: runCorr,
        attemptNumber: null,
        failureCategory: terminal.failureCategory,
      },
    })
  }

  return inferred
}

/**
 * Normalizes persisted audit events and run snapshot columns into a deterministic,
 * monotonically ordered canonical timeline that keeps recorded events distinct
 * from inferred run state and redacts secret or token values.
 */
export function buildCanonicalTimeline(
  input: BuildCanonicalTimelineInput,
): CanonicalTimelineEntry[] {
  const maxEntries = Math.max(1, Math.min(500, input.maxEntries ?? DEFAULT_MAX_TIMELINE_ENTRIES))
  const runCorrelationId = sanitizeCorrelationId(input.run?.correlationId)
  const fallbackCorrelationId = sanitizeCorrelationId(input.correlationId) ?? runCorrelationId

  const candidates: SortableTimelineCandidate[] = []
  const recordedTypes = new Set<CanonicalLifecycleEventType>()

  let earliestRecordedMs = Number.MAX_SAFE_INTEGER
  for (const event of input.auditEvents) {
    const ts = normalizeTimestamp(event.createdAt, 0)
    if (ts.ms > 0 && ts.ms < earliestRecordedMs) {
      earliestRecordedMs = ts.ms
    }
  }
  if (earliestRecordedMs === Number.MAX_SAFE_INTEGER) earliestRecordedMs = 0

  for (let index = 0; index < input.auditEvents.length; index++) {
    const event = input.auditEvents[index]
    if (!event) continue
    const payload = toRecord(event.payload)
    const mapped = mapRawAuditEventToCanonical(event.eventType, payload)
    recordedTypes.add(mapped.canonicalType)

    const ts = normalizeTimestamp(event.createdAt, earliestRecordedMs + index)
    const eventCorr = sanitizeCorrelationId(payload['correlationId']) ?? fallbackCorrelationId

    const rawId = event.id.trim().length > 0 ? event.id.trim() : `audit-${index}`
    const safeId = rawId.slice(0, 160)

    candidates.push({
      ms: ts.ms,
      priority: 0,
      origIndex: index,
      entry: {
        id: safeId,
        occurredAt: ts.iso,
        stage: mapped.stage,
        canonicalType: mapped.canonicalType,
        rawType: event.eventType.slice(0, 160) || 'unknown',
        summary: summarizeRecordedEvent(mapped.canonicalType, event.eventType, payload),
        provenance: 'recorded_event',
        correlationId: eventCorr,
        attemptNumber: extractAttemptNumber(payload),
        failureCategory: extractPayloadFailureCategory(mapped.canonicalType, payload),
      },
    })
  }

  if (input.run) {
    candidates.push(
      ...buildInferredEntries(
        input.run,
        recordedTypes,
        fallbackCorrelationId,
        input.auditEvents.length,
      ),
    )
  }

  candidates.sort((left, right) => {
    if (left.ms !== right.ms) return left.ms - right.ms
    if (left.priority !== right.priority) return left.priority - right.priority
    return left.origIndex - right.origIndex
  })

  const bounded =
    candidates.length <= maxEntries
      ? candidates
      : [
          ...candidates.slice(0, Math.min(25, Math.floor(maxEntries / 4))),
          ...candidates.slice(
            candidates.length - (maxEntries - Math.min(25, Math.floor(maxEntries / 4))),
          ),
        ]

  return bounded.map((item, sequence) => ({
    ...item.entry,
    sequence,
  }))
}

export interface ExtractWorkerLeaseTelemetryInput {
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly knownLeaseTokens?: readonly string[]
  readonly maxEntries?: number
}

const MAX_LEASE_EVENTS = 200

function pickNonNegativeInt(
  payload: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const val = payload[key]
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
      return val
    }
  }
  return null
}

function resolveLeaseTransition(
  rawType: string,
  canonicalType: CanonicalLifecycleEventType,
  payload: Readonly<Record<string, unknown>>,
): LeaseObservabilityEntry['transition'] | null {
  const explicit = payload['transition']
  if (
    explicit === 'acquired' ||
    explicit === 'renewed' ||
    explicit === 'expired' ||
    explicit === 'reclaimed' ||
    explicit === 'fenced' ||
    explicit === 'released'
  ) {
    return explicit
  }

  switch (canonicalType) {
    case 'lease.acquired':
      return 'acquired'
    case 'lease.renewed':
      return 'renewed'
    case 'lease.expired':
      return 'expired'
    case 'recovery.reclaimed':
      return 'reclaimed'
    case 'lease.fenced':
      return 'fenced'
    case 'lease.released':
      return 'released'
    default:
      break
  }

  if (
    (rawType === 'run.succeeded' ||
      rawType === 'run.failed' ||
      rawType === 'run.stopped' ||
      rawType === 'run.aborted' ||
      rawType === 'run.not_reproduced' ||
      rawType === 'run.unfixable_failure') &&
    (typeof payload['workerId'] === 'string' ||
      typeof payload['leaseGeneration'] === 'number' ||
      payload['via'] === 'lease_release')
  ) {
    return 'released'
  }
  return null
}

/**
 * Extracts chronological worker & lease lifecycle transitions from persisted
 * audit events while scrubbing secrets, token strings, and any caller-known lease tokens.
 */
export function extractWorkerLeaseTelemetry(
  input: ExtractWorkerLeaseTelemetryInput,
): LeaseObservabilityEntry[] {
  const secrets = input.knownLeaseTokens ?? []
  const maxEntries = Math.max(1, Math.min(MAX_LEASE_EVENTS, input.maxEntries ?? MAX_LEASE_EVENTS))
  const candidates: Array<{ ms: number; origIndex: number; entry: LeaseObservabilityEntry }> = []

  for (let index = 0; index < input.auditEvents.length; index++) {
    const event = input.auditEvents[index]
    if (!event) continue
    const payload = toRecord(event.payload)
    const mapped = mapRawAuditEventToCanonical(event.eventType, payload)
    const transition = resolveLeaseTransition(event.eventType, mapped.canonicalType, payload)
    if (!transition) continue

    const rawWorker = pickNonEmptyString(payload, [
      'workerId',
      'leaseOwner',
      'previousOwner',
      'newOwner',
    ])
    const workerId = rawWorker ? scrubTelemetryText(rawWorker, 128, secrets) : null
    const safeWorkerId = workerId && workerId !== REDACTED ? workerId : null

    const rawDetail = pickNonEmptyString(payload, ['detail', 'reason', 'error', 'message'])
    const detail = rawDetail
      ? scrubTelemetryText(rawDetail, 500, secrets)
      : payload['retry'] === true
        ? 'Lease transition during retry execution.'
        : null

    const ts = normalizeTimestamp(event.createdAt, index)
    candidates.push({
      ms: ts.ms,
      origIndex: index,
      entry: {
        occurredAt: ts.iso,
        transition,
        workerId: safeWorkerId,
        leaseGeneration: pickNonNegativeInt(payload, ['leaseGeneration', 'generation']),
        recoveryCount: pickNonNegativeInt(payload, ['recoveryCount']),
        detail,
      },
    })
  }

  candidates.sort((left, right) => left.ms - right.ms || left.origIndex - right.origIndex)
  return candidates.slice(-maxEntries).map((item) => item.entry)
}

export interface ObservabilitySandboxInput {
  readonly verdict?: string | null | undefined
  readonly commands?: readonly string[] | null | undefined
  readonly durationMs?: number | null | undefined
  readonly exitCode?: number | null | undefined
  readonly output?: string | null | undefined
  readonly environment?: string | null | undefined
  readonly attemptNumber?: number | null | undefined
  readonly startedAt?: Date | string | null | undefined
  readonly finishedAt?: Date | string | null | undefined
}

export interface ParseValidationTelemetryInput {
  readonly sandboxResults?: readonly ObservabilitySandboxInput[] | undefined
  readonly auditEvents?: readonly ObservabilityAuditInput[] | undefined
  readonly rawOutput?: string | null | undefined
  readonly environment?: string | null | undefined
}

export interface ParsedValidationCounts {
  readonly total: number | null
  readonly passed: number | null
  readonly failed: number | null
  readonly skipped: number | null
  readonly partialSignal: boolean
}

function classifyCommandStage(command: string): string {
  const normalized = command.trim().toLowerCase()
  if (!normalized) return 'unknown'
  if (
    /(\bnpm\s+(ci|install|i)\b|\bpnpm\s+(install|i)\b|\byarn\s+install\b|\bpip3?\s+install\b|\bpoetry\s+install\b)/.test(
      normalized,
    )
  ) {
    return 'install'
  }
  if (/\b(typecheck|tsc)\b/.test(normalized)) return 'typecheck'
  if (/\b(lint|eslint|ruff|flake8)\b/.test(normalized)) return 'lint'
  if (/\b(build|vite\s+build)\b/.test(normalized)) return 'build'
  if (/\b(pytest|vitest|mocha|jest|node\s+.*--test|npm\s+test|pnpm\s+test)\b/.test(normalized)) {
    return 'test'
  }
  return scrubTelemetryText(command, 64)
}

/**
 * Parses test pass/fail/skip/total counts from standard Node test runner,
 * Vitest/Jest, Pytest, or Mocha stdout summaries without synthesizing counts
 * when output omits them.
 */
export function parseValidationOutputCounts(
  rawOutput: string | null | undefined,
): ParsedValidationCounts {
  if (typeof rawOutput !== 'string' || rawOutput.trim().length === 0) {
    return { total: null, passed: null, failed: null, skipped: null, partialSignal: false }
  }

  // Node native test runner: `ℹ tests N`, `ℹ pass N`, `ℹ fail N`, `ℹ skipped N`
  const nodeTests = rawOutput.match(/^(?:ℹ\s+)?tests\s+(\d+)\s*$/im)
  const nodePass = rawOutput.match(/^(?:ℹ\s+)?pass\s+(\d+)\s*$/im)
  const nodeFail = rawOutput.match(/^(?:ℹ\s+)?fail\s+(\d+)\s*$/im)
  const nodeSkip = rawOutput.match(/^(?:ℹ\s+)?skipped\s+(\d+)\s*$/im)
  if (nodeTests || nodePass || nodeFail) {
    const total = nodeTests ? Number(nodeTests[1]) : null
    const passed = nodePass ? Number(nodePass[1]) : null
    const failed = nodeFail ? Number(nodeFail[1]) : null
    const skipped = nodeSkip ? Number(nodeSkip[1]) : 0
    return {
      total: total ?? (passed !== null && failed !== null ? passed + failed + skipped : null),
      passed,
      failed,
      skipped: nodeSkip ? skipped : null,
      partialSignal: total === null || passed === null || failed === null,
    }
  }

  // Vitest summary: `Tests  1 failed | 9 passed | 2 skipped (12)` or `Tests  8 passed (8)`
  const vitestLine = rawOutput.match(/^\s*Tests\s+([^\n]+)$/im)
  if (vitestLine?.[1]) {
    const segment = vitestLine[1]
    const vPass = segment.match(/(\d+)\s+passed/i)
    const vFail = segment.match(/(\d+)\s+failed/i)
    const vSkip = segment.match(/(\d+)\s+skipped/i)
    const vTotal = segment.match(/\((\d+)\)/)
    if (vPass || vFail || vSkip || vTotal) {
      const passed = vPass ? Number(vPass[1]) : 0
      const failed = vFail ? Number(vFail[1]) : 0
      const skipped = vSkip ? Number(vSkip[1]) : 0
      const total = vTotal ? Number(vTotal[1]) : passed + failed + skipped
      return { total, passed, failed, skipped, partialSignal: !vTotal }
    }
  }

  // Pytest summary line: `=== 10 passed, 2 failed, 1 skipped in 1.23s ===`
  const pytestPass = rawOutput.match(/\b(\d+)\s+passed\b/i)
  const pytestFail = rawOutput.match(/\b(\d+)\s+failed\b/i)
  const pytestErr = rawOutput.match(/\b(\d+)\s+errors?\b/i)
  const pytestSkip = rawOutput.match(/\b(\d+)\s+skipped\b/i)
  if (pytestPass || pytestFail || pytestErr) {
    const passed = pytestPass ? Number(pytestPass[1]) : 0
    const failed = (pytestFail ? Number(pytestFail[1]) : 0) + (pytestErr ? Number(pytestErr[1]) : 0)
    const skipped = pytestSkip ? Number(pytestSkip[1]) : 0
    return {
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      partialSignal: pytestErr !== null,
    }
  }

  // Mocha summary: `10 passing` / `2 failing` / `1 pending`
  const mochaPass = rawOutput.match(/\b(\d+)\s+passing\b/i)
  const mochaFail = rawOutput.match(/\b(\d+)\s+failing\b/i)
  const mochaSkip = rawOutput.match(/\b(\d+)\s+pending\b/i)
  if (mochaPass || mochaFail) {
    const passed = mochaPass ? Number(mochaPass[1]) : 0
    const failed = mochaFail ? Number(mochaFail[1]) : 0
    const skipped = mochaSkip ? Number(mochaSkip[1]) : 0
    return {
      total: passed + failed + skipped,
      passed,
      failed,
      skipped,
      partialSignal: false,
    }
  }

  return { total: null, passed: null, failed: null, skipped: null, partialSignal: false }
}

function extractFailureExcerpt(rawOutput: string): string | null {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => line.length > 0 && /(fail|error|exception|timed out|timeout|assert)/i.test(line),
    )
  if (lines.length === 0) return null
  return scrubTelemetryText(lines.slice(0, 6).join(' | '), 1000)
}

/**
 * Aggregates validation stages, counts, duration, environment, and an explicit
 * completeness assessment ('complete' | 'partial' | 'unknown') without claiming
 * full suite coverage when checks are missing, fast-check-only, or interrupted.
 */
export function parseValidationTelemetry(
  input: ParseValidationTelemetryInput,
): ValidationTelemetrySummary {
  const sandboxList = input.sandboxResults ?? []
  const latestSandbox = sandboxList[sandboxList.length - 1]

  const validationEvents = (input.auditEvents ?? []).filter((event) => {
    const canonical = mapRawAuditEventToCanonical(event.eventType, toRecord(event.payload))
    return canonical.stage === 'validation'
  })
  const latestAudit = validationEvents[validationEvents.length - 1]
  const auditPayload = toRecord(latestAudit?.payload)

  const stages: string[] = []
  const seenStages = new Set<string>()
  const pushStage = (label: string) => {
    const safe = scrubTelemetryText(label, 128)
    if (safe && !seenStages.has(safe) && stages.length < 50) {
      seenStages.add(safe)
      stages.push(safe)
    }
  }

  if (Array.isArray(auditPayload['stages'])) {
    for (const stageItem of auditPayload['stages']) {
      if (typeof stageItem === 'string') pushStage(stageItem)
    }
  }
  for (const command of latestSandbox?.commands ?? []) {
    pushStage(classifyCommandStage(command))
  }

  const structuredPassed = pickNonNegativeInt(auditPayload, ['passed'])
  const structuredFailed = pickNonNegativeInt(auditPayload, ['failed'])
  const structuredSkipped = pickNonNegativeInt(auditPayload, ['skipped'])
  const structuredTotal = pickNonNegativeInt(auditPayload, ['total'])

  const rawOutput =
    input.rawOutput ??
    latestSandbox?.output ??
    pickNonEmptyString(auditPayload, ['output', 'stdout', 'stderr'])
  const parsedCounts = parseValidationOutputCounts(rawOutput)

  const total = structuredTotal ?? parsedCounts.total
  const passed = structuredPassed ?? parsedCounts.passed
  const failed = structuredFailed ?? parsedCounts.failed
  const skipped = structuredSkipped ?? parsedCounts.skipped

  const durationMs =
    (typeof latestSandbox?.durationMs === 'number' && Number.isFinite(latestSandbox.durationMs)
      ? Math.max(0, Math.round(latestSandbox.durationMs))
      : null) ??
    pickNonNegativeInt(auditPayload, ['durationMs']) ??
    (() => {
      if (latestSandbox?.startedAt && latestSandbox?.finishedAt) {
        const start = normalizeTimestamp(latestSandbox.startedAt, 0).ms
        const end = normalizeTimestamp(latestSandbox.finishedAt, 0).ms
        if (end >= start && start > 0) return Math.round(end - start)
      }
      return null
    })()

  const rawEnv =
    latestSandbox?.environment ??
    pickNonEmptyString(auditPayload, ['environment', 'image', 'sandboxImage']) ??
    input.environment ??
    null
  const environment = rawEnv ? scrubTelemetryText(rawEnv, 128) : null

  const verdict = latestSandbox?.verdict ?? pickNonEmptyString(auditPayload, ['verdict']) ?? null
  const isPartialFlag =
    auditPayload['completeness'] === 'partial' ||
    auditPayload['fastCheckOnly'] === true ||
    auditPayload['partial'] === true ||
    parsedCounts.partialSignal

  const explicitFailure =
    pickNonEmptyString(auditPayload, ['failureSummary', 'error', 'reason']) ??
    (rawOutput && (verdict === 'fail' || verdict === 'error' || verdict === 'timeout')
      ? extractFailureExcerpt(rawOutput)
      : null)
  const failureSummary = explicitFailure ? scrubTelemetryText(explicitFailure, 1000) : null

  const hasAnyValidationSignal =
    sandboxList.length > 0 ||
    validationEvents.length > 0 ||
    Boolean(rawOutput && rawOutput.trim().length > 0) ||
    total !== null ||
    passed !== null ||
    failed !== null

  let completeness: ValidationCompleteness = 'unknown'
  if (hasAnyValidationSignal) {
    const hasExactCounts = total !== null && passed !== null && failed !== null
    const completedVerdict = verdict === 'pass' || verdict === 'fail'
    if (completedVerdict && hasExactCounts && !isPartialFlag) {
      completeness = 'complete'
    } else if (
      verdict === 'timeout' ||
      verdict === 'error' ||
      completedVerdict ||
      stages.length > 0 ||
      hasExactCounts ||
      total !== null ||
      passed !== null ||
      failed !== null ||
      auditPayload['completeness'] === 'partial'
    ) {
      completeness = 'partial'
    }
  }

  return {
    stages,
    total,
    passed,
    failed,
    skipped,
    durationMs,
    environment,
    completeness,
    failureSummary,
  }
}

export interface BuildModelTelemetryInput {
  readonly runId?: string
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly toolInvocations?: Parameters<typeof aggregateRunUsage>[1]
}

export interface ModelTelemetryResult {
  readonly usage: RunUsageSummary
  readonly modelRetries: number
  readonly modelFailureClass: string | null
}

function classifyModelFailureString(
  rawType: string,
  payload: Readonly<Record<string, unknown>>,
): string | null {
  const explicit = pickNonEmptyString(payload, ['modelFailureClass', 'failureClass'])
  if (explicit) return scrubTelemetryText(explicit, 128)

  const message = pickNonEmptyString(payload, ['reason', 'error', 'message']) ?? ''
  if (rawType === 'run.provider_limited') {
    return payload['quota'] === true ? 'quota_exceeded' : 'rate_limited'
  }
  if (rawType === 'run.provider_skipped') return 'rate_limited'
  if (rawType === 'run.provider_unavailable') return 'provider_unavailable'

  if (
    rawType === 'agent.failed' ||
    rawType === 'agent.run' ||
    rawType === 'run.agent_tried' ||
    rawType === 'run.diagnosing' ||
    rawType === 'run.patching'
  ) {
    if (/(quota|billing|credit)/i.test(message)) return 'quota_exceeded'
    if (/(rate.?limit|429|too many requests)/i.test(message)) return 'rate_limited'
    if (/(context.?length|maximum context|token.?limit)/i.test(message)) {
      return 'context_length_exceeded'
    }
    if (/(timeout|timed out|deadline)/i.test(message)) return 'timeout'
    if (/(unavailable|not logged in|authentication|unauthorized|401|403)/i.test(message)) {
      return 'provider_unavailable'
    }
    if (rawType === 'agent.failed' || message.length > 0) return 'provider_error'
  }

  return null
}

/**
 * Aggregates model invocation counts, token usage, retries, and sanitized model
 * failure classification while reusing aggregateRunUsage so unverified pricing
 * strictly remains unavailable (`amountUsd = null`).
 */
export function buildModelTelemetry(input: BuildModelTelemetryInput): ModelTelemetryResult {
  const normalizedEvents: AuditEvent[] = input.auditEvents.map((event, index) => ({
    id: event.id || `evt-${index}`,
    runId: input.runId ?? '00000000-0000-0000-0000-000000000000',
    eventType: event.eventType,
    payload: toRecord(event.payload),
    actorUserId: null,
    createdAt: normalizeTimestamp(event.createdAt, index).iso,
  }))

  const usage = aggregateRunUsage(normalizedEvents, input.toolInvocations ?? [])

  let modelRetries = 0
  let modelFailureClass: string | null = null
  let triedCount = 0

  for (const event of normalizedEvents) {
    const payload = toRecord(event.payload)
    const retriesField = pickNonNegativeInt(payload, ['retries', 'retryCount'])
    if (retriesField !== null) {
      modelRetries += retriesField
    } else if (
      event.eventType === 'run.provider_switched' ||
      event.eventType === 'run.provider_limited' ||
      event.eventType === 'run.provider_unavailable'
    ) {
      modelRetries += 1
    } else if (event.eventType === 'agent.run' && payload['retry'] === true) {
      modelRetries += 1
    } else if (event.eventType === 'run.agent_tried') {
      triedCount += 1
      if (triedCount > 1 || payload['retry'] === true) modelRetries += 1
    }

    const classified = classifyModelFailureString(event.eventType, payload)
    if (classified) {
      modelFailureClass = classified
    }
  }

  return {
    usage,
    modelRetries,
    modelFailureClass,
  }
}

export interface ExtractGitPublicationTelemetryInput {
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly run?:
    Pick<ObservabilityRunSnapshot, 'id' | 'prNumber' | 'prUrl' | 'prHeadSha'> | null | undefined
  readonly prPublication?:
    | {
        readonly number?: number | null | undefined
        readonly githubPrNumber?: number | null | undefined
        readonly url?: string | null | undefined
        readonly prUrl?: string | null | undefined
        readonly headSha?: string | null | undefined
      }
    | null
    | undefined
  readonly patchAttempts?:
    | readonly {
        readonly outcome?: string | null | undefined
      }[]
    | undefined
}

const MAX_GIT_OPERATIONS = 100
const MAX_GIT_FAILURES = 50

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 12) : ''
}

/**
 * Extracts branch, patch apply, commit, remote reconciliation, PR lifecycle,
 * and publication failure telemetry cleanly with strict credential redaction.
 */
export function extractGitPublicationTelemetry(
  input: ExtractGitPublicationTelemetryInput,
): GitPublicationTelemetry {
  let branch: string | null = null
  let patchApplied = (input.patchAttempts ?? []).some((attempt) => attempt.outcome === 'success')
  let commitCreated = false
  let pushedHeadSha: string | null = pickNonEmptyString(
    {
      pubHead: input.prPublication?.headSha ?? null,
      runHead: input.run?.prHeadSha ?? null,
    },
    ['pubHead', 'runHead'],
  )
  let remoteReconciled = false
  let unresolvedDivergence = false
  let prNumber: number | null =
    (typeof input.prPublication?.number === 'number' && input.prPublication.number > 0
      ? input.prPublication.number
      : null) ??
    (typeof input.prPublication?.githubPrNumber === 'number' &&
    input.prPublication.githubPrNumber > 0
      ? input.prPublication.githubPrNumber
      : null) ??
    (typeof input.run?.prNumber === 'number' && input.run.prNumber > 0 ? input.run.prNumber : null)

  const rawPrUrl =
    input.prPublication?.url ?? input.prPublication?.prUrl ?? input.run?.prUrl ?? null
  let prUrl: string | null = rawPrUrl ? scrubTelemetryText(rawPrUrl, 1024) : null

  const operations: string[] = []
  const failures: string[] = []
  const pushOp = (label: string) => {
    const safe = scrubTelemetryText(label, 256)
    if (safe && operations.length < MAX_GIT_OPERATIONS) {
      operations.push(safe)
    }
  }
  const pushFail = (label: string) => {
    const safe = scrubTelemetryText(label, 500)
    if (safe && failures.length < MAX_GIT_FAILURES) {
      failures.push(safe)
    }
  }

  for (const event of input.auditEvents) {
    const payload = toRecord(event.payload)
    const mapped = mapRawAuditEventToCanonical(event.eventType, payload)

    const payloadBranch = pickNonEmptyString(payload, ['branch', 'headRef', 'branchName'])
    if (payloadBranch) branch = scrubTelemetryText(payloadBranch, 256)

    const payloadHeadSha = pickNonEmptyString(payload, [
      'pushedHeadSha',
      'newHeadSha',
      'headSha',
      'commitSha',
    ])
    if (payloadHeadSha) pushedHeadSha = scrubTelemetryText(payloadHeadSha, 128)

    const payloadPr = payload['prNumber']
    if (typeof payloadPr === 'number' && Number.isInteger(payloadPr) && payloadPr > 0) {
      prNumber = payloadPr
    }
    const payloadUrl = pickNonEmptyString(payload, ['prUrl', 'url'])
    if (payloadUrl && mapped.stage === 'publication') {
      prUrl = scrubTelemetryText(payloadUrl, 1024)
    }

    const op = pickNonEmptyString(payload, ['operation', 'toolName', 'step', 'action'])
    const ok = payload['ok'] !== false

    if (event.eventType === 'run.patched' || event.eventType === 'candidate.generated') {
      if (ok) patchApplied = true
    }

    if (event.eventType === 'git.operation' || event.eventType === 'run.publishing') {
      if (op === 'apply_patch' || op === 'git_apply_patch') {
        if (ok) patchApplied = true
        pushOp(ok ? 'patch_apply' : 'patch_apply_failed')
      } else if (op === 'commit' || op === 'git_commit') {
        if (ok) commitCreated = true
        pushOp(ok ? `commit_created(${shortSha(pushedHeadSha)})` : 'commit_failed')
      } else if (op === 'push' || op === 'git_push') {
        pushOp(ok ? `git_push(${shortSha(pushedHeadSha)})` : 'git_push_failed')
      } else if (op === 'reconcile' || payload['reconciled'] === true) {
        if (ok) {
          remoteReconciled = true
          unresolvedDivergence = false
        }
        pushOp(ok ? 'remote_reconcile' : 'remote_reconcile_failed')
      } else if (op) {
        pushOp(branch ? `${op}(${branch})` : op)
      } else if (event.eventType === 'run.publishing') {
        pushOp('publish_started')
      }
      if (!ok) {
        const err = pickNonEmptyString(payload, ['error', 'reason', 'message'])
        if (err) pushFail(err)
      }
      continue
    }

    if (event.eventType === 'agent.tool') {
      const toolName = pickNonEmptyString(payload, ['toolName', 'tool'])
      if (
        toolName &&
        (toolName.startsWith('git_') ||
          toolName === 'open_pull_request' ||
          toolName === 'merge_pull_request')
      ) {
        pushOp(ok ? toolName : `${toolName}_failed`)
        if (toolName === 'git_apply_patch' && ok) patchApplied = true
        if (toolName === 'git_commit' && ok) commitCreated = true
        if (!ok) {
          const err = pickNonEmptyString(payload, ['error', 'reason', 'message'])
          if (err) pushFail(`${toolName}: ${err}`)
        }
      }
      continue
    }

    switch (mapped.canonicalType) {
      case 'git.commit_created':
        commitCreated = true
        patchApplied = true
        pushOp(
          pushedHeadSha ? `git.commit_created(${shortSha(pushedHeadSha)})` : 'git.commit_created',
        )
        break
      case 'git.pushed':
        commitCreated = true
        if (payload['reconciled'] === true) {
          remoteReconciled = true
          unresolvedDivergence = false
        }
        pushOp(pushedHeadSha ? `git.pushed(${shortSha(pushedHeadSha)})` : 'git.pushed')
        break
      case 'git.remote_diverged':
        unresolvedDivergence = true
        remoteReconciled = false
        pushOp('git.remote_diverged')
        pushFail(
          pickNonEmptyString(payload, ['reason', 'error', 'message']) ??
            'Remote branch diverged unexpectedly.',
        )
        break
      case 'pr.opened':
        commitCreated = true
        pushOp(prNumber ? `pr.opened(#${prNumber})` : 'pr.opened')
        break
      case 'pr.updated':
        commitCreated = true
        remoteReconciled = true
        unresolvedDivergence = false
        pushOp(prNumber ? `pr.updated(#${prNumber})` : 'pr.updated')
        break
      case 'pr.reconciled':
        remoteReconciled = true
        unresolvedDivergence = false
        pushOp(prNumber ? `pr.reconciled(#${prNumber})` : 'pr.reconciled')
        break
      case 'pr.merged':
        commitCreated = true
        pushOp(prNumber ? `pr.merged(#${prNumber})` : 'pr.merged')
        break
      case 'pr.awaiting_review':
        pushOp(prNumber ? `pr.awaiting_review(#${prNumber})` : 'pr.awaiting_review')
        break
      case 'pr.publication_failed':
        pushOp('pr.publication_failed')
        pushFail(
          pickNonEmptyString(payload, ['reason', 'error', 'message']) ?? 'PR publication failed.',
        )
        break
      default:
        break
    }
  }

  if (!branch && (commitCreated || prNumber !== null || pushedHeadSha !== null) && input.run?.id) {
    branch = scrubTelemetryText(`adamant/${input.run.id}`, 256)
  }

  return {
    branch,
    patchApplied,
    commitCreated,
    pushedHeadSha,
    remoteReconciled: remoteReconciled && !unresolvedDivergence,
    prNumber,
    prUrl,
    operations,
    failures,
  }
}

export interface ClassifyRunFailureInput {
  readonly run?: Pick<ObservabilityRunSnapshot, 'status' | 'failureReason'> | null | undefined
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly sandboxResults?: readonly ObservabilitySandboxInput[] | undefined
  readonly patchAttempts?:
    | readonly {
        readonly outcome?: string | null | undefined
        readonly failureReason?: string | null | undefined
      }[]
    | undefined
}

interface ClassificationCandidate {
  readonly category: FailureCategory
  readonly weight: number
  readonly source: string
  readonly summary: string | null
}

const FAILURE_TERMINAL_STATUSES = new Set([
  'failed',
  'stopped',
  'cancelled',
  'aborted',
  'not_reproduced',
  'unfixable',
])

function classifyTextSignal(text: string): FailureCategory | null {
  const normalized = text.toLowerCase()
  if (
    /(protected path|security policy|forbidden diff|validator.*modified|secret detected|cwe-|prompt injection)/.test(
      normalized,
    )
  ) {
    return 'security'
  }
  if (
    /(repository denied|unauthorized|forbidden|permission denied|not authorized|access denied|installation denied)/.test(
      normalized,
    )
  ) {
    return 'authorization'
  }
  if (
    /(fenced|lease expired|lease lost|recovery exhausted|max recoveries|abandon)/.test(normalized)
  ) {
    return 'recovery'
  }
  if (
    /(cancelled|canceled|aborted by|stopped by|maintainer stopped|user stopped)/.test(normalized)
  ) {
    return 'cancellation'
  }
  if (
    /(github api|octokit|pull request.*failed|pr creation|pr publication|merge failed|422.*pull)/.test(
      normalized,
    )
  ) {
    return 'github'
  }
  if (
    /(remote.*diverg|git push|git commit|git apply|checkout failed|non-fast-forward|merge conflict check)/.test(
      normalized,
    )
  ) {
    return 'git'
  }
  if (
    /(docker|daemon|sandbox unavailable|econnrefused|enotfound|enospc|disk full|spawn .* enoent|postgres|connection refused|oomkilled)/.test(
      normalized,
    )
  ) {
    return 'infrastructure'
  }
  if (
    /(not reproduced|cannot reproduce|could not reproduce|unfixable|no baseline failure)/.test(
      normalized,
    )
  ) {
    return 'reproduction'
  }
  if (
    /(rate.?limit|quota|provider.?unavailable|provider.?limited|context.?length|agent failed|no candidate|model.*error|invalid patch)/.test(
      normalized,
    )
  ) {
    return 'generation'
  }
  if (
    /(validation failed|test failed|tests failed|lint failed|typecheck failed|sandbox.*timed out|timed out while running suite|exit code [1-9])/.test(
      normalized,
    )
  ) {
    return 'validation'
  }
  return null
}

/**
 * Classifies run failures into the canonical 11-category taxonomy while refusing
 * false precision when evidence is missing, generic, or conflicting.
 */
export function classifyRunFailure(input: ClassifyRunFailureInput): FailureClassification | null {
  const candidates: ClassificationCandidate[] = []
  const sources: string[] = []
  const pushSource = (src: string) => {
    const safe = scrubTelemetryText(src, 128)
    if (safe && !sources.includes(safe) && sources.length < 20) {
      sources.push(safe)
    }
  }

  const addCandidate = (
    category: FailureCategory,
    weight: number,
    source: string,
    summary: string | null,
  ) => {
    candidates.push({ category, weight, source, summary })
    pushSource(source)
  }

  const runStatus = input.run?.status ?? ''
  const isFailureStatus = FAILURE_TERMINAL_STATUSES.has(runStatus)
  const runReason = input.run?.failureReason ?? null

  if (runStatus === 'not_reproduced' || runStatus === 'unfixable') {
    addCandidate('reproduction', 10, `status:${runStatus}`, runReason)
  } else if (runStatus === 'stopped' || runStatus === 'cancelled' || runStatus === 'aborted') {
    addCandidate('cancellation', 10, `status:${runStatus}`, runReason)
  }

  if (runReason) {
    const cat = classifyTextSignal(runReason)
    if (cat) {
      addCandidate(cat, 8, 'run:failureReason', runReason)
    } else {
      pushSource('run:failureReason')
    }
  }

  for (const event of input.auditEvents) {
    const payload = toRecord(event.payload)
    const msg = pickNonEmptyString(payload, [
      'reason',
      'error',
      'message',
      'detail',
      'failureSummary',
    ])
    const explicitCat = FailureCategorySchema.safeParse(payload['failureCategory'])
    if (explicitCat.success && explicitCat.data !== 'unclassified') {
      addCandidate(explicitCat.data, 9, `event:${event.eventType}`, msg)
      continue
    }

    switch (event.eventType) {
      case 'repository.denied':
        addCandidate('authorization', 10, `event:${event.eventType}`, msg)
        break
      case 'security.blocked':
      case 'patch.rejected':
        addCandidate(
          msg ? (classifyTextSignal(msg) ?? 'security') : 'security',
          9,
          `event:${event.eventType}`,
          msg,
        )
        break
      case 'run.stopped':
      case 'run.aborted':
      case 'run.hitl_aborted':
      case 'run.cancelled':
        addCandidate('cancellation', 10, `event:${event.eventType}`, msg)
        break
      case 'lease.fenced':
        addCandidate('recovery', 9, `event:${event.eventType}`, msg)
        break
      case 'run.sandbox_unavailable':
        addCandidate('infrastructure', 9, `event:${event.eventType}`, msg)
        break
      case 'run.not_reproduced':
      case 'run.no_failure':
      case 'run.unfixable_failure':
      case 'run.conflict_check_failed':
        addCandidate('reproduction', 9, `event:${event.eventType}`, msg)
        break
      case 'run.publish_failed':
      case 'run.merge_failed':
      case 'pr.publication_failed':
        addCandidate('github', 9, `event:${event.eventType}`, msg)
        break
      case 'git.remote_diverged':
      case 'run.remote_branch_divergence_unexplained':
        addCandidate('git', 9, `event:${event.eventType}`, msg)
        break
      case 'git.operation':
        if (payload['ok'] === false) {
          addCandidate('git', 8, `event:${event.eventType}`, msg)
        }
        break
      case 'run.provider_limited':
      case 'run.provider_unavailable':
      case 'agent.failed':
        addCandidate('generation', 8, `event:${event.eventType}`, msg)
        break
      case 'run.sandboxed': {
        const verdict = payload['verdict']
        if (verdict === 'fail' || verdict === 'timeout') {
          addCandidate(
            msg ? (classifyTextSignal(msg) ?? 'validation') : 'validation',
            7,
            `event:${event.eventType}:${String(verdict)}`,
            msg,
          )
        } else if (verdict === 'error') {
          addCandidate(
            msg ? (classifyTextSignal(msg) ?? 'infrastructure') : 'infrastructure',
            6,
            `event:${event.eventType}:error`,
            msg,
          )
        }
        break
      }
      case 'run.failed':
      case 'worker.failed':
      case 'heal.failed': {
        if (msg) {
          const textCat = classifyTextSignal(msg)
          if (textCat) {
            addCandidate(textCat, 7, `event:${event.eventType}`, msg)
          } else {
            pushSource(`event:${event.eventType}`)
          }
        } else {
          pushSource(`event:${event.eventType}`)
        }
        break
      }
      default:
        break
    }
  }

  const latestSandbox = (input.sandboxResults ?? [])[
    Math.max(0, (input.sandboxResults ?? []).length - 1)
  ]
  if (latestSandbox && (latestSandbox.verdict === 'fail' || latestSandbox.verdict === 'timeout')) {
    const outCat = latestSandbox.output ? classifyTextSignal(latestSandbox.output) : null
    addCandidate(
      outCat ?? 'validation',
      7,
      `sandbox:verdict=${latestSandbox.verdict}`,
      latestSandbox.output ? extractFailureExcerpt(latestSandbox.output) : null,
    )
  } else if (latestSandbox && latestSandbox.verdict === 'error') {
    const outCat = latestSandbox.output ? classifyTextSignal(latestSandbox.output) : null
    addCandidate(
      outCat ?? 'infrastructure',
      6,
      'sandbox:verdict=error',
      latestSandbox.output ? extractFailureExcerpt(latestSandbox.output) : null,
    )
  }

  const latestPatch = (input.patchAttempts ?? [])[
    Math.max(0, (input.patchAttempts ?? []).length - 1)
  ]
  if (latestPatch?.outcome === 'failed_validation') {
    addCandidate(
      latestPatch.failureReason
        ? (classifyTextSignal(latestPatch.failureReason) ?? 'validation')
        : 'validation',
      6,
      'patch:failed_validation',
      latestPatch.failureReason ?? null,
    )
  }

  if (candidates.length === 0 && !isFailureStatus && !runReason) {
    return null
  }

  if (candidates.length === 0) {
    const fallbackSummary = runReason ? scrubTelemetryText(runReason, 1000) : null
    if (isFailureStatus) pushSource(`status:${runStatus}`)
    return {
      category: 'unclassified',
      confidence: 'low',
      uncertain: true,
      summary: fallbackSummary ?? 'Failure recorded without sufficient structured evidence.',
      evidenceSources: sources,
    }
  }

  // Aggregate total weight per distinct category
  const weights = new Map<FailureCategory, number>()
  const bestSummaryByCategory = new Map<FailureCategory, string | null>()
  for (const item of candidates) {
    weights.set(item.category, (weights.get(item.category) ?? 0) + item.weight)
    if (!bestSummaryByCategory.get(item.category) && item.summary) {
      bestSummaryByCategory.set(item.category, item.summary)
    }
  }

  const ranked = [...weights.entries()].sort((left, right) => right[1] - left[1])
  const top = ranked[0]
  const runnerUp = ranked[1]

  if (!top) {
    return {
      category: 'unclassified',
      confidence: 'low',
      uncertain: true,
      summary: runReason ? scrubTelemetryText(runReason, 1000) : null,
      evidenceSources: sources,
    }
  }

  // Competing close categories stay explicitly uncertain rather than asserting false precision
  const tiedOrClose = runnerUp !== undefined && top[1] - runnerUp[1] <= 2
  const chosenCategory = tiedOrClose && top[1] <= 7 ? 'unclassified' : top[0]
  const rawSummary = bestSummaryByCategory.get(top[0]) ?? runReason ?? null
  const summary = rawSummary ? scrubTelemetryText(rawSummary, 1000) : null

  const confidence: FailureClassification['confidence'] =
    chosenCategory === 'unclassified' ? 'low' : tiedOrClose || top[1] < 8 ? 'medium' : 'high'

  return {
    category: chosenCategory,
    confidence,
    uncertain: confidence !== 'high',
    summary,
    evidenceSources: sources,
  }
}

export interface BuildRunObservabilitySummaryInput {
  readonly run?: ObservabilityRunSnapshot | undefined
  readonly auditEvents: readonly ObservabilityAuditInput[]
  readonly sandboxResults?: readonly ObservabilitySandboxInput[] | undefined
  readonly prPublication?: ExtractGitPublicationTelemetryInput['prPublication']
  readonly patchAttempts?:
    | readonly {
        readonly outcome?: string | null | undefined
        readonly failureReason?: string | null | undefined
      }[]
    | undefined
  readonly toolInvocations?: Parameters<typeof aggregateRunUsage>[1] | undefined
  readonly correlationId?: string | null | undefined
  readonly knownLeaseTokens?: readonly string[] | undefined
  readonly environment?: string | null | undefined
}

/**
 * Resolves the cohesive `RunObservabilitySummary` projection across canonical
 * timeline, lease transitions, validation counts/completeness, model usage/retries,
 * git/PR lifecycle, failure classification, and correlation ID.
 */
export function buildRunObservabilitySummary(
  input: BuildRunObservabilitySummaryInput,
): RunObservabilitySummary {
  let eventCorrelationId: string | null = null
  for (const event of input.auditEvents) {
    const corr = sanitizeCorrelationId(toRecord(event.payload)['correlationId'])
    if (corr) {
      eventCorrelationId = corr
      break
    }
  }

  const correlationId =
    sanitizeCorrelationId(input.correlationId) ??
    sanitizeCorrelationId(input.run?.correlationId) ??
    eventCorrelationId ??
    null

  const timeline = buildCanonicalTimeline({
    auditEvents: input.auditEvents,
    ...(input.run ? { run: input.run } : {}),
    correlationId,
  })
  const leaseEvents = extractWorkerLeaseTelemetry({
    auditEvents: input.auditEvents,
    ...(input.knownLeaseTokens ? { knownLeaseTokens: input.knownLeaseTokens } : {}),
  })
  const validation = parseValidationTelemetry({
    auditEvents: input.auditEvents,
    ...(input.sandboxResults ? { sandboxResults: input.sandboxResults } : {}),
    ...(input.environment !== undefined ? { environment: input.environment } : {}),
  })
  const gitPublication = extractGitPublicationTelemetry({
    auditEvents: input.auditEvents,
    ...(input.run ? { run: input.run } : {}),
    ...(input.prPublication !== undefined ? { prPublication: input.prPublication } : {}),
    ...(input.patchAttempts ? { patchAttempts: input.patchAttempts } : {}),
  })
  const failureClassification = classifyRunFailure({
    auditEvents: input.auditEvents,
    ...(input.run ? { run: input.run } : {}),
    ...(input.sandboxResults ? { sandboxResults: input.sandboxResults } : {}),
    ...(input.patchAttempts ? { patchAttempts: input.patchAttempts } : {}),
  })
  const modelTelemetry = buildModelTelemetry({
    auditEvents: input.auditEvents,
    ...(input.run?.id ? { runId: input.run.id } : {}),
    ...(input.toolInvocations ? { toolInvocations: input.toolInvocations } : {}),
  })

  return {
    correlationId,
    timeline,
    leaseEvents,
    validation,
    gitPublication,
    failureClassification,
    modelRetries: modelTelemetry.modelRetries,
    modelFailureClass: modelTelemetry.modelFailureClass,
  }
}
