import {
  type AuditEvent,
  type HitlDecisionRecord,
  type LatestPatch,
  type PatchAttemptSummary,
  type RunEvidenceSummary,
  type RunListQuery,
  type RunStatus,
  type RunSummary,
  type RunTriageEvidence,
  type RunUsageSummary,
  type RunWorkerLease,
  type SandboxResult,
  RUN_LIST_DEFAULT_LIMIT,
  RUN_LIST_MAX_LIMIT,
} from '@adamant/contract'
import { redactText } from '../../shared/redact.ts'

export interface TelemetryRunRow {
  status: RunStatus
  leaseOwner?: string | null
  leaseGeneration?: number | null
  leasedUntil?: Date | string | null
  heartbeatAt?: Date | string | null
  recoveryCount?: number | null
  untestedCandidate?: unknown
}

export interface ToolInvocationRow {
  toolName: string
  outcome: string
}

function asIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
}

function asNonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function asOptionalText(value: unknown, maxLength = 2000): string | null {
  if (typeof value !== 'string') return null
  const trimmed = redactText(value).trim()
  if (trimmed.length === 0) return null
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 3)}...` : trimmed
}

/** Derives worker lease supervision metadata from run durability columns (`US-08`). */
export function deriveWorkerLease(row: TelemetryRunRow, now: Date = new Date()): RunWorkerLease {
  const leaseOwner =
    typeof row.leaseOwner === 'string' && row.leaseOwner.trim().length > 0
      ? redactText(row.leaseOwner.trim()).slice(0, 128)
      : null
  const leasedUntil = asIso(row.leasedUntil)
  const heartbeatAt = asIso(row.heartbeatAt)
  const leaseGeneration = asNonNegInt(row.leaseGeneration ?? 0)
  const recoveryCount = asNonNegInt(row.recoveryCount ?? 0)
  const hasUntestedCandidate =
    row.untestedCandidate !== null &&
    row.untestedCandidate !== undefined &&
    row.untestedCandidate !== false

  let state: RunWorkerLease['state'] = 'unclaimed'
  if (leaseOwner !== null && leasedUntil !== null) {
    state = Date.parse(leasedUntil) > now.getTime() ? 'active' : 'expired'
  } else if (leaseOwner !== null) {
    state = row.status === 'running' || row.status === 'publishing' ? 'active' : 'expired'
  }

  return {
    state,
    leaseOwner,
    leaseGeneration,
    leasedUntil,
    heartbeatAt,
    recoveryCount,
    hasUntestedCandidate,
  }
}

/**
 * Aggregates token/model usage from `agent.run` audit events and tool counts from `tool_invocations`.
 * USD cost is never fabricated when rate tables are unconfigured (`status: 'unavailable'`).
 */
export function aggregateRunUsage(
  auditEvents: readonly AuditEvent[],
  toolInvocations: readonly ToolInvocationRow[],
): RunUsageSummary {
  const modelMap = new Map<
    string,
    {
      provider: string
      model: string | null
      transport: string | null
      requests: number
      inputTokens: number
      cachedTokens: number
      outputTokens: number
      reasoningTokens: number
      durationMs: number
      hasDuration: boolean
    }
  >()

  let totalRequests = 0
  let totalInput = 0
  let totalCached = 0
  let totalOutput = 0
  let totalReasoning = 0
  let totalDuration = 0

  for (const event of auditEvents) {
    if (event.eventType !== 'agent.run') continue
    const payload = event.payload
    const provider =
      typeof payload.provider === 'string' && payload.provider.trim().length > 0
        ? payload.provider.trim().slice(0, 64)
        : 'unknown'
    const model =
      typeof payload.model === 'string' && payload.model.trim().length > 0
        ? payload.model.trim().slice(0, 128)
        : null
    const transport =
      typeof payload.transport === 'string' && payload.transport.trim().length > 0
        ? payload.transport.trim().slice(0, 32)
        : null
    const usage =
      typeof payload.usage === 'object' && payload.usage !== null && !Array.isArray(payload.usage)
        ? (payload.usage as Record<string, unknown>)
        : {}

    const requests = asNonNegInt(payload.requests)
    const input = asNonNegInt(usage.input)
    const cached = asNonNegInt(usage.cached)
    const output = asNonNegInt(usage.output)
    const reasoning = asNonNegInt(usage.reasoning)
    const duration =
      typeof payload.durationMs === 'number' &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs >= 0
        ? Math.floor(payload.durationMs)
        : null

    totalRequests += requests
    totalInput += input
    totalCached += cached
    totalOutput += output
    totalReasoning += reasoning
    if (duration !== null) totalDuration += duration

    const key = `${provider}::${model ?? ''}::${transport ?? ''}`
    const existing = modelMap.get(key)
    if (existing) {
      existing.requests += requests
      existing.inputTokens += input
      existing.cachedTokens += cached
      existing.outputTokens += output
      existing.reasoningTokens += reasoning
      if (duration !== null) {
        existing.durationMs += duration
        existing.hasDuration = true
      }
    } else {
      modelMap.set(key, {
        provider,
        model,
        transport,
        requests,
        inputTokens: input,
        cachedTokens: cached,
        outputTokens: output,
        reasoningTokens: reasoning,
        durationMs: duration ?? 0,
        hasDuration: duration !== null,
      })
    }
  }

  const toolMap = new Map<string, { count: number; failedCount: number }>()
  let failedCalls = 0
  for (const row of toolInvocations) {
    const name = row.toolName.trim().slice(0, 128) || 'unknown'
    const failed = row.outcome !== 'ok' && row.outcome !== 'success' && row.outcome !== 'passed'
    if (failed) failedCalls += 1
    const entry = toolMap.get(name)
    if (entry) {
      entry.count += 1
      if (failed) entry.failedCount += 1
    } else {
      toolMap.set(name, { count: 1, failedCount: failed ? 1 : 0 })
    }
  }

  const hasAnyUsage = totalRequests > 0 || totalInput > 0 || totalOutput > 0
  const methodology = hasAnyUsage
    ? `Recorded ${totalRequests} model request(s) (${totalInput} input, ${totalOutput} output tokens); USD cost is unavailable because no verified provider pricing table is configured.`
    : 'No agent model usage has been recorded for this run yet, and no verified pricing table is configured.'

  return {
    models: Array.from(modelMap.values()).map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      transport: entry.transport,
      requests: entry.requests,
      inputTokens: entry.inputTokens,
      cachedTokens: entry.cachedTokens,
      outputTokens: entry.outputTokens,
      reasoningTokens: entry.reasoningTokens,
      durationMs: entry.hasDuration ? entry.durationMs : null,
    })),
    totals: {
      requests: totalRequests,
      inputTokens: totalInput,
      cachedTokens: totalCached,
      outputTokens: totalOutput,
      reasoningTokens: totalReasoning,
      durationMs: totalDuration,
    },
    tools: {
      totalCalls: toolInvocations.length,
      failedCalls,
      byTool: Array.from(toolMap.entries())
        .map(([toolName, stats]) => ({
          toolName,
          count: stats.count,
          failedCount: stats.failedCount,
        }))
        .sort((a, b) => b.count - a.count || a.toolName.localeCompare(b.toolName)),
    },
    cost: {
      status: 'unavailable',
      currency: null,
      amountUsd: null,
      methodology,
    },
  }
}

export function extractRunReasons(
  auditEvents: readonly AuditEvent[],
  patchAttempts: readonly PatchAttemptSummary[],
): {
  escalationReason: string | null
  cancellationReason: string | null
  failureReason: string | null
} {
  let escalationReason: string | null = null
  let cancellationReason: string | null = null
  let failureReason: string | null = null

  // Walk oldest-to-newest so latest reason wins when retries happen.
  for (const event of auditEvents) {
    const p = event.payload
    if (event.eventType === 'run.resumed') {
      // A resume starts the run over: reasons from before it no longer describe the run.
      escalationReason = null
      cancellationReason = null
      failureReason = null
    } else if (event.eventType === 'run.escalated') {
      escalationReason = asOptionalText(p.reason) ?? escalationReason
    } else if (event.eventType === 'run.stopped' || event.eventType === 'run.hitl_aborted') {
      cancellationReason =
        asOptionalText(p.reason) ??
        (event.eventType === 'run.hitl_aborted'
          ? 'Aborted by maintainer decision'
          : 'Stopped by maintainer')
    } else if (
      event.eventType === 'run.failed' ||
      event.eventType === 'heal.failed' ||
      event.eventType === 'agent.failed' ||
      event.eventType === 'worker.failed'
    ) {
      failureReason =
        asOptionalText(p.reason) ??
        asOptionalText(p.error) ??
        asOptionalText(p.message) ??
        failureReason
    }
  }

  if (failureReason === null) {
    for (let i = patchAttempts.length - 1; i >= 0; i -= 1) {
      const candidate = patchAttempts[i]
      if (candidate?.failureReason) {
        failureReason = asOptionalText(candidate.failureReason)
        if (failureReason) break
      }
    }
  }

  return { escalationReason, cancellationReason, failureReason }
}

/** Synthesizes honest tested / untested / uncertain supervision evidence without inventing guarantees. */
export function buildEvidenceSummary(input: {
  run: RunSummary
  triage: RunTriageEvidence | null
  sandboxResults: readonly SandboxResult[]
  patchAttempts: readonly PatchAttemptSummary[]
  hitlDecisions: readonly HitlDecisionRecord[]
  auditEvents: readonly AuditEvent[]
  latestPatch: LatestPatch | null
  worker: RunWorkerLease
}): RunEvidenceSummary {
  const testedSet = new Set<string>()
  let hasTimedOutOrErroredSandbox = false
  let hasSandboxWithoutCommands = false

  for (const result of input.sandboxResults) {
    if (result.verdict === 'timeout' || result.verdict === 'error') {
      hasTimedOutOrErroredSandbox = true
    }
    const commands = result.commands ?? []
    if (commands.length === 0) {
      hasSandboxWithoutCommands = true
    } else {
      for (const cmd of commands) {
        const cleaned = redactText(cmd).trim()
        if (cleaned.length > 0) testedSet.add(cleaned.slice(0, 256))
      }
    }
  }

  const candidateSandboxResults = input.sandboxResults.filter((r) => r.attempt > 0)
  const latestSandbox = candidateSandboxResults[candidateSandboxResults.length - 1]
  let untestedNote: string | null = null
  if (input.worker.hasUntestedCandidate) {
    untestedNote =
      'A generated patch candidate has not yet completed clean sandbox verification on the current attempt.'
  } else if (
    input.patchAttempts.length > 0 &&
    (latestSandbox === undefined || latestSandbox.verdict !== 'pass')
  ) {
    untestedNote = 'No passing candidate sandbox verification exists for the latest patch attempt.'
  } else if (input.run.status === 'queued' || input.run.status === 'running') {
    untestedNote = 'Run execution has not finished producing final verified candidate results.'
  }

  const uncertainItems: string[] = []
  if (input.triage === null) {
    uncertainItems.push('No structured baseline triage record was persisted.')
  }
  if (hasSandboxWithoutCommands) {
    uncertainItems.push('One or more sandbox executions did not record an explicit command list.')
  }
  if (hasTimedOutOrErroredSandbox) {
    uncertainItems.push(
      'At least one sandbox execution ended with timeout or infrastructure error rather than clean test completion.',
    )
  }
  if (input.worker.state === 'expired' && input.run.status === 'running') {
    uncertainItems.push(
      'Worker lease is currently expired while status is still running; pending lease recovery or escalation.',
    )
  }
  if (input.run.execution === 'local') {
    uncertainItems.push(
      'Local interactive heal telemetry only includes events synced to the API; workstation shell output stays local.',
    )
  }

  const limitations: string[] = []
  if (input.latestPatch?.truncated) {
    limitations.push('Latest passing patch diff exceeded API display limits and is truncated.')
  }
  if (input.hitlDecisions.length === 0 && input.run.status === 'awaiting_hitl') {
    limitations.push('Awaiting authorized maintainer review before publication can proceed.')
  }

  const reasons = extractRunReasons(input.auditEvents, input.patchAttempts)

  return {
    testedChecks: Array.from(testedSet),
    untestedNote,
    uncertainItems,
    limitations,
    escalationReason: reasons.escalationReason,
    cancellationReason: reasons.cancellationReason,
    failureReason: reasons.failureReason,
  }
}

export function normalizeRunListQuery(raw: RunListQuery | undefined): {
  status?: readonly RunStatus[]
  repositoryId?: string
  q?: string
  from?: string
  to?: string
  limit: number
  offset: number
} {
  return {
    ...(raw?.status && raw.status.length > 0 ? { status: raw.status } : {}),
    ...(raw?.repositoryId ? { repositoryId: raw.repositoryId } : {}),
    ...(raw?.q ? { q: raw.q.trim().toLowerCase() } : {}),
    ...(raw?.from ? { from: raw.from } : {}),
    ...(raw?.to ? { to: raw.to } : {}),
    limit: Math.min(Math.max(raw?.limit ?? RUN_LIST_DEFAULT_LIMIT, 1), RUN_LIST_MAX_LIMIT),
    offset: Math.max(raw?.offset ?? 0, 0),
  }
}

export function filterAndPaginateRuns(
  runs: readonly RunSummary[],
  rawQuery?: RunListQuery,
): {
  runs: RunSummary[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
} {
  const query = normalizeRunListQuery(rawQuery)
  const fromMs = query.from ? Date.parse(query.from) : null
  const toMs = query.to ? Date.parse(query.to) : null

  const filtered = runs.filter((run) => {
    if (query.status && !query.status.includes(run.status)) return false
    if (query.repositoryId && run.repositoryId !== query.repositoryId) return false
    if (query.q) {
      const needle = query.q
      const hay = `${run.id} ${run.sourceSha} ${run.targetBranch}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    if (fromMs !== null || toMs !== null) {
      const updatedMs = Date.parse(run.updatedAt)
      if (fromMs !== null && updatedMs < fromMs) return false
      if (toMs !== null && updatedMs > toMs) return false
    }
    return true
  })

  const page = filtered.slice(query.offset, query.offset + query.limit)
  return {
    runs: page,
    total: filtered.length,
    limit: query.limit,
    offset: query.offset,
    hasMore: query.offset + page.length < filtered.length,
  }
}
