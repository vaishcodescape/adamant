import {
  type ApiRunDetail,
  type Repository,
  type RunEvidenceSummary,
  type RunStatus,
  type RunSummary,
  type RunUsageSummary,
} from '@adamant/desktop-contract'

export interface AvailableRunControls {
  readonly canCancel: boolean
  readonly canEscalate: boolean
  readonly canRetry: boolean
  readonly canDecideHitl: boolean
  readonly canApprove: boolean
}

export function getAvailableControls(detail: ApiRunDetail): AvailableRunControls {
  const { status } = detail.run
  const canCancel = status === 'queued' || status === 'running'
  const canEscalate = status === 'queued' || status === 'running' || status === 'changes_requested'
  const canRetry = status === 'aborted' || status === 'failed'
  const canDecideHitl = status === 'awaiting_hitl'
  const canApprove = canDecideHitl && detail.prPublication !== null
  return { canCancel, canEscalate, canRetry, canDecideHitl, canApprove }
}

const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set([
  'succeeded',
  'aborted',
  'failed',
  'report_only',
])

export function formatRunDuration(
  run: Pick<RunSummary, 'createdAt' | 'updatedAt' | 'status'>,
  nowMs = Date.now(),
): string {
  const start = Date.parse(run.createdAt)
  if (Number.isNaN(start)) return 'Unknown'
  const end = TERMINAL_STATUSES.has(run.status) ? Date.parse(run.updatedAt) : nowMs
  const elapsedMs = Math.max(0, (Number.isNaN(end) ? nowMs : end) - start)
  const totalSec = Math.floor(elapsedMs / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const formatted =
    hours > 0
      ? `${hours}h ${minutes}m ${seconds}s`
      : minutes > 0
        ? `${minutes}m ${seconds}s`
        : `${seconds}s`
  return TERMINAL_STATUSES.has(run.status) ? formatted : `${formatted} (active)`
}

export interface FormattedCostDisplay {
  readonly label: string
  readonly detail: string
}

/**
 * Formats USD cost honestly: when pricing is unavailable or incomplete, returns `Unavailable`
 * (or `Partial`) with methodology — never fabricating `$0.00`.
 */
export function formatUsageCostDisplay(usage: RunUsageSummary | undefined): FormattedCostDisplay {
  if (!usage) {
    return {
      label: 'Unavailable',
      detail: 'No model usage or billing telemetry was recorded for this run yet.',
    }
  }
  const { cost } = usage
  if (cost.status === 'unavailable' || cost.amountUsd === null || cost.currency === null) {
    return {
      label: 'Unavailable',
      detail: cost.methodology,
    }
  }
  if (cost.status === 'partial') {
    return {
      label: `Partial ($${cost.amountUsd.toFixed(4)})`,
      detail: cost.methodology,
    }
  }
  return {
    label: `$${cost.amountUsd.toFixed(4)} ${cost.currency}`,
    detail: cost.methodology,
  }
}

const UNCERTAIN_OUTCOME_PATTERN =
  /can't reach|took too long|network|timeout|aborted|disconnected|failed to fetch|busy or down/i

/**
 * Distinguishes stale optimistic version conflicts (`409`), forbidden actions (`403`), and
 * ambiguous disconnect/timeout failures so the maintainer never believes an interrupted action succeeded.
 */
export function describeControlError(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : String(error ?? '').trim()
  if (!message) {
    return 'Action status could not be confirmed. Refresh the run to verify persisted state before retrying.'
  }
  if (/version|changed while you were working|conflict/i.test(message)) {
    return `${message} Refreshing run state is required so you review the latest version before acting.`
  }
  if (UNCERTAIN_OUTCOME_PATTERN.test(message)) {
    return `${message} Outcome is unconfirmed — this action was NOT retried automatically. Refresh run status before retrying.`
  }
  return message
}

export interface SupervisionOverview {
  readonly runId: string
  readonly shortSha: string
  readonly repositoryLabel: string
  readonly executionLabel: string
  readonly durationLabel: string
  readonly attempts: number
  readonly recoveryCount: number
  readonly workerStateLabel: string
  readonly leaseDetail: string | null
  readonly hasUntestedCandidate: boolean
  readonly escalationReason: string | null
  readonly cancellationReason: string | null
  readonly failureReason: string | null
  readonly evidenceSummary: RunEvidenceSummary | null
}

export function buildSupervisionOverview(
  detail: ApiRunDetail,
  repository: Pick<Repository, 'owner' | 'name'> | null | undefined,
  nowMs = Date.now(),
): SupervisionOverview {
  const { run, worker, evidenceSummary } = detail
  const recoveryCount = worker?.recoveryCount ?? run.recoveryCount ?? 0
  const workerState = worker?.state ?? run.workerState ?? 'unclaimed'
  const workerStateLabel =
    workerState === 'active'
      ? `Active lease (gen ${worker?.leaseGeneration ?? 0})`
      : workerState === 'expired'
        ? `Expired lease (gen ${worker?.leaseGeneration ?? 0})`
        : 'Unclaimed'
  const leaseDetail =
    worker?.leaseOwner !== null && worker?.leaseOwner !== undefined
      ? `${worker.leaseOwner}${worker.leasedUntil ? ` until ${worker.leasedUntil}` : ''}`
      : null

  return {
    runId: run.id,
    shortSha: run.sourceSha.slice(0, 8),
    repositoryLabel: repository ? `${repository.owner}/${repository.name}` : run.repositoryId,
    executionLabel: run.execution === 'local' ? 'Local workstation' : 'VPS worker',
    durationLabel: formatRunDuration(run, nowMs),
    attempts: detail.patchAttempts?.length ?? run.attempts ?? detail.sandboxResults.length,
    recoveryCount,
    workerStateLabel,
    leaseDetail,
    hasUntestedCandidate:
      worker?.hasUntestedCandidate === true || run.hasUntestedCandidate === true,
    escalationReason: evidenceSummary?.escalationReason ?? run.escalationReason ?? null,
    cancellationReason: evidenceSummary?.cancellationReason ?? run.cancellationReason ?? null,
    failureReason: evidenceSummary?.failureReason ?? run.failureReason ?? null,
    evidenceSummary: evidenceSummary ?? null,
  }
}

export function historyTimeBounds(
  preset: 'all' | '24h' | '7d' | '30d',
  nowMs = Date.now(),
): {
  from?: string
} {
  if (preset === 'all') return {}
  const hours = preset === '24h' ? 24 : preset === '7d' ? 24 * 7 : 24 * 30
  return { from: new Date(nowMs - hours * 3_600_000).toISOString() }
}

export type HistoryScope = 'all' | 'tasks' | 'messages'

export const HISTORY_STATUS_OPTIONS: readonly RunStatus[] = [
  'queued',
  'running',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
  'report_only',
]

/** The statuses `healTone` calls 'attention': the heals waiting on the user. */
const ATTENTION_STATUSES: ReadonlySet<RunStatus> = new Set(['awaiting_hitl', 'changes_requested'])

export function isStatusInHistoryScope(status: RunStatus, scope: HistoryScope): boolean {
  if (scope === 'all') return true
  const waiting = ATTENTION_STATUSES.has(status)
  return scope === 'messages' ? waiting : !waiting
}

export function historyScopeStatuses(scope: HistoryScope): RunStatus[] {
  return HISTORY_STATUS_OPTIONS.filter((status) => isStatusInHistoryScope(status, scope))
}

/**
 * Ensures the status filter sent to `GET /runs` never violates the active scope tab
 * (`All`, `Tasks`, `Messages`) and resets out-of-scope selections cleanly.
 */
export function resolveHistoryStatusQuery(
  scope: HistoryScope,
  statusFilter: RunStatus | 'all',
): {
  readonly availableStatuses: RunStatus[]
  readonly effectiveStatusFilter: RunStatus | 'all'
  readonly queryStatuses: RunStatus[] | undefined
} {
  const availableStatuses = historyScopeStatuses(scope)
  const effectiveStatusFilter =
    statusFilter !== 'all' && isStatusInHistoryScope(statusFilter, scope) ? statusFilter : 'all'
  const queryStatuses =
    effectiveStatusFilter !== 'all'
      ? [effectiveStatusFilter]
      : scope !== 'all'
        ? availableStatuses
        : undefined
  return { availableStatuses, effectiveStatusFilter, queryStatuses }
}
