// `import type`, not inline `type` names: an all-inline import still loads the
// module at runtime, and the tests run this file without a bundler.
import type {
  ApiRunDetail,
  ApiUser,
  AuditEvent,
  CanonicalLifecycleEventType,
  CanonicalTimelineEntry,
  FailureCategory,
  FailureClassification,
  GitPublicationTelemetry,
  GithubInstallationStatus,
  HitlDecisionAction,
  HitlDecisionRecord,
  HitlDecisionResult,
  LatestPatch,
  LeaseObservabilityEntry,
  ObservabilityStage,
  PatchAttemptSummary,
  PatchFile,
  PrPublication,
  Repository,
  RunEvidenceSummary,
  RunKind,
  RunListPage,
  RunObservabilitySummary,
  RunStatus,
  RunSummary,
  RunTriageEvidence,
  RunUsageSummary,
  RunWorkerLease,
  RunWorkerState,
  SandboxResult,
  SandboxVerdict,
  TimelineProvenance,
  UserSettings,
  ValidationCompleteness,
  ValidationTelemetrySummary,
} from '@adamant/desktop-contract'

/**
 * The API is ours, but a proxy, an older server or a bug can still answer with
 * something else. Main checks the shape before the renderer builds on it, so a
 * bad response is one clear error instead of a blank screen.
 */
export class BadResponseError extends Error {
  constructor(what: string) {
    // The person sees `bad_response`'s words; what was malformed is for the log.
    super("Adamant's server sent a reply this version can't read. Update Adamant and try again.")
    console.error(`[api] unexpected ${what} in a reply; is ADAMANT_API_URL the Adamant API?`)
  }
}

const RUN_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'report_only',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
]

const RUN_KINDS: readonly RunKind[] = ['ci', 'cd', 'security', 'conflict']

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

const WORKER_STATES: readonly RunWorkerState[] = ['active', 'expired', 'unclaimed']
const HITL_ACTIONS: readonly HitlDecisionAction[] = ['approve', 'request_changes', 'abort']

const optString = (v: unknown, maxLength = 4000): string | null =>
  typeof v === 'string' ? (v.length > maxLength ? v.slice(0, maxLength) : v) : null
const stringList = (v: unknown, maxItems = 200): string[] =>
  Array.isArray(v)
    ? v
        .filter((item): item is string => typeof item === 'string')
        .slice(0, maxItems)
        .map((item) => (item.length > 512 ? item.slice(0, 512) : item))
    : []

function runSummary(v: unknown): RunSummary {
  if (
    !isObject(v) ||
    !isString(v.id) ||
    !isString(v.repositoryId) ||
    !isString(v.sourceSha) ||
    !isString(v.targetBranch) ||
    !RUN_STATUSES.includes(v.status as RunStatus) ||
    typeof v.version !== 'number' ||
    !isString(v.createdAt) ||
    !isString(v.updatedAt)
  ) {
    throw new BadResponseError('run')
  }
  return {
    id: v.id,
    repositoryId: v.repositoryId,
    sourceSha: v.sourceSha,
    targetBranch: v.targetBranch,
    status: v.status as RunStatus,
    ...(isString(v.kind) && RUN_KINDS.includes(v.kind as RunKind)
      ? { kind: v.kind as RunKind }
      : { kind: 'ci' as const }),
    ...(v.execution === 'local' || v.execution === 'worker' ? { execution: v.execution } : {}),
    version: v.version,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    // Only a GitHub pull request link is passed on: the renderer opens it in the browser.
    ...(typeof v.prNumber === 'number' &&
    Number.isInteger(v.prNumber) &&
    v.prNumber > 0 &&
    isString(v.prUrl) &&
    /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(v.prUrl)
      ? { prNumber: v.prNumber, prUrl: v.prUrl }
      : {}),
    ...(SANDBOX_VERDICTS.includes(v.sandboxVerdict as SandboxVerdict)
      ? { sandboxVerdict: v.sandboxVerdict as SandboxVerdict }
      : {}),
    ...(typeof v.attempts === 'number' && Number.isInteger(v.attempts) && v.attempts >= 0
      ? { attempts: v.attempts }
      : {}),
    ...(typeof v.recoveryCount === 'number' &&
    Number.isInteger(v.recoveryCount) &&
    v.recoveryCount >= 0
      ? { recoveryCount: v.recoveryCount }
      : {}),
    ...(WORKER_STATES.includes(v.workerState as RunWorkerState)
      ? { workerState: v.workerState as RunWorkerState }
      : {}),
    ...(typeof v.hasUntestedCandidate === 'boolean'
      ? { hasUntestedCandidate: v.hasUntestedCandidate }
      : {}),
    ...('escalationReason' in v ? { escalationReason: optString(v.escalationReason) } : {}),
    ...('failureReason' in v ? { failureReason: optString(v.failureReason) } : {}),
    ...('cancellationReason' in v ? { cancellationReason: optString(v.cancellationReason) } : {}),
  }
}

function auditEvent(v: unknown): AuditEvent {
  if (!isObject(v) || !isString(v.id) || !isString(v.eventType) || !isString(v.createdAt)) {
    throw new BadResponseError('audit event')
  }
  return {
    id: v.id,
    runId: isString(v.runId) ? v.runId : null,
    eventType: v.eventType,
    payload: isObject(v.payload) ? v.payload : {},
    actorUserId: isString(v.actorUserId) ? v.actorUserId : null,
    createdAt: v.createdAt,
  }
}

export function runList(body: unknown): RunSummary[] {
  if (!isObject(body) || !Array.isArray(body.runs)) throw new BadResponseError('run list')
  return body.runs.map(runSummary)
}

export function runListPage(body: unknown): RunListPage {
  if (!isObject(body) || !Array.isArray(body.runs)) throw new BadResponseError('run list page')
  const mapped = body.runs.map(runSummary)
  const total = isCount(body.total) ? body.total : mapped.length
  const limit = isCount(body.limit) && body.limit > 0 ? body.limit : 50
  const offset = isCount(body.offset) ? body.offset : 0
  const hasMore = typeof body.hasMore === 'boolean' ? body.hasMore : offset + mapped.length < total
  return { runs: mapped, total, limit, offset, hasMore }
}

const SANDBOX_VERDICTS: readonly SandboxVerdict[] = ['pass', 'fail', 'timeout', 'error']

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function sandboxResult(v: unknown): SandboxResult {
  if (
    !isObject(v) ||
    !isCount(v.attempt) ||
    !SANDBOX_VERDICTS.includes(v.verdict as SandboxVerdict) ||
    !isString(v.createdAt)
  ) {
    throw new BadResponseError('sandbox result')
  }
  const commands = Array.isArray(v.commands) ? stringList(v.commands) : undefined
  return {
    attempt: v.attempt,
    verdict: v.verdict as SandboxVerdict,
    durationMs: isCount(v.durationMs) ? v.durationMs : null,
    createdAt: v.createdAt,
    ...('candidateHash' in v ? { candidateHash: optString(v.candidateHash) } : {}),
    ...('baseSha' in v ? { baseSha: optString(v.baseSha) } : {}),
    ...(commands !== undefined ? { commands } : {}),
    ...('exitCode' in v
      ? {
          exitCode:
            typeof v.exitCode === 'number' && Number.isInteger(v.exitCode) ? v.exitCode : null,
        }
      : {}),
    ...('artifactRef' in v ? { artifactRef: optString(v.artifactRef) } : {}),
  }
}

/** The renderer offers this link to the browser, so only an https URL gets through. */
function httpsUrl(v: unknown): string | null {
  if (!isString(v)) return null
  try {
    const parsed = new URL(v)
    return parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

function prPublication(v: unknown): PrPublication | null {
  if (v === null || v === undefined) return null
  const url = isObject(v) ? httpsUrl(v.url) : null
  if (!isObject(v) || !isCount(v.number) || v.number === 0 || url === null) {
    throw new BadResponseError('pull request')
  }
  return {
    number: v.number,
    url,
    headSha: isString(v.headSha) ? v.headSha : null,
    body: typeof v.body === 'string' ? v.body : null,
  }
}

function patchFile(v: unknown): PatchFile {
  if (!isObject(v) || !isString(v.path) || !isCount(v.additions) || !isCount(v.deletions)) {
    throw new BadResponseError('patch file')
  }
  return { path: v.path, additions: v.additions, deletions: v.deletions }
}

function latestPatch(v: unknown): LatestPatch | null {
  if (v === null || v === undefined) return null
  if (!isObject(v) || typeof v.diff !== 'string' || !Array.isArray(v.files)) {
    throw new BadResponseError('patch')
  }
  return { diff: v.diff, truncated: v.truncated === true, files: v.files.map(patchFile) }
}

function workerLease(v: unknown): RunWorkerLease | undefined {
  if (!isObject(v) || !WORKER_STATES.includes(v.state as RunWorkerState)) return undefined
  return {
    state: v.state as RunWorkerState,
    leaseOwner: optString(v.leaseOwner),
    leaseGeneration: isCount(v.leaseGeneration) ? v.leaseGeneration : 0,
    leasedUntil: optString(v.leasedUntil),
    heartbeatAt: optString(v.heartbeatAt),
    recoveryCount: isCount(v.recoveryCount) ? v.recoveryCount : 0,
    hasUntestedCandidate: v.hasUntestedCandidate === true,
  }
}

function triageEvidence(v: unknown): RunTriageEvidence | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (!isObject(v) || !isString(v.id) || !isString(v.createdAt)) return null
  return {
    id: v.id,
    category: optString(v.category),
    reasonCode: optString(v.reasonCode),
    filePath: optString(v.filePath),
    lineNumber: typeof v.lineNumber === 'number' && v.lineNumber > 0 ? v.lineNumber : null,
    parsedError: optString(v.parsedError),
    failingTests: stringList(v.failingTests),
    createdAt: v.createdAt,
  }
}

function patchAttemptSummaryList(v: unknown): PatchAttemptSummary[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: PatchAttemptSummary[] = []
  for (const item of v) {
    if (
      !isObject(item) ||
      !isString(item.id) ||
      !isCount(item.attemptNumber) ||
      !isString(item.createdAt)
    ) {
      continue
    }
    const outcome =
      item.outcome === 'pending' ||
      item.outcome === 'passed' ||
      item.outcome === 'failed' ||
      item.outcome === 'error'
        ? item.outcome
        : 'pending'
    out.push({
      id: item.id,
      attemptNumber: item.attemptNumber,
      candidateHash: optString(item.candidateHash) ?? '',
      outcome,
      failureReason: optString(item.failureReason),
      startedAt: optString(item.startedAt),
      finishedAt: optString(item.finishedAt),
      createdAt: item.createdAt,
    })
  }
  return out
}

function hitlDecisionRecordList(v: unknown): HitlDecisionRecord[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: HitlDecisionRecord[] = []
  for (const item of v) {
    if (
      !isObject(item) ||
      !isString(item.id) ||
      !HITL_ACTIONS.includes(item.action as HitlDecisionAction) ||
      !isString(item.decidedByUserId) ||
      !isString(item.decidedAt)
    ) {
      continue
    }
    out.push({
      id: item.id,
      action: item.action as HitlDecisionAction,
      reason: optString(item.reason),
      decidedByUserId: item.decidedByUserId,
      decidedAt: item.decidedAt,
      runVersion: isCount(item.runVersion) ? item.runVersion : 0,
      candidateHash: optString(item.candidateHash),
      baseSha: optString(item.baseSha),
    })
  }
  return out
}

function runUsageSummary(v: unknown): RunUsageSummary | undefined {
  if (!isObject(v) || !isObject(v.totals) || !isObject(v.tools) || !isObject(v.cost)) {
    return undefined
  }
  const models = Array.isArray(v.models)
    ? v.models.filter(isObject).map((m) => ({
        provider: optString(m.provider) ?? 'unknown',
        model: optString(m.model),
        transport: optString(m.transport),
        requests: isCount(m.requests) ? m.requests : 0,
        inputTokens: isCount(m.inputTokens) ? m.inputTokens : 0,
        cachedTokens: isCount(m.cachedTokens) ? m.cachedTokens : 0,
        outputTokens: isCount(m.outputTokens) ? m.outputTokens : 0,
        reasoningTokens: isCount(m.reasoningTokens) ? m.reasoningTokens : 0,
        durationMs: isCount(m.durationMs) ? m.durationMs : null,
      }))
    : []
  const byTool = Array.isArray(v.tools.byTool)
    ? v.tools.byTool.filter(isObject).map((t) => ({
        toolName: optString(t.toolName) ?? 'unknown',
        count: isCount(t.count) ? t.count : 0,
        failedCount: isCount(t.failedCount) ? t.failedCount : 0,
      }))
    : []
  const costStatus =
    v.cost.status === 'unavailable' || v.cost.status === 'partial' || v.cost.status === 'estimated'
      ? v.cost.status
      : 'unavailable'
  return {
    models,
    totals: {
      requests: isCount(v.totals.requests) ? v.totals.requests : 0,
      inputTokens: isCount(v.totals.inputTokens) ? v.totals.inputTokens : 0,
      cachedTokens: isCount(v.totals.cachedTokens) ? v.totals.cachedTokens : 0,
      outputTokens: isCount(v.totals.outputTokens) ? v.totals.outputTokens : 0,
      reasoningTokens: isCount(v.totals.reasoningTokens) ? v.totals.reasoningTokens : 0,
      durationMs: isCount(v.totals.durationMs) ? v.totals.durationMs : 0,
    },
    tools: {
      totalCalls: isCount(v.tools.totalCalls) ? v.tools.totalCalls : 0,
      failedCalls: isCount(v.tools.failedCalls) ? v.tools.failedCalls : 0,
      byTool,
    },
    cost: {
      status: costStatus,
      currency: v.cost.currency === 'USD' ? 'USD' : null,
      amountUsd:
        typeof v.cost.amountUsd === 'number' && v.cost.amountUsd >= 0 ? v.cost.amountUsd : null,
      methodology: optString(v.cost.methodology) ?? 'Pricing methodology not reported.',
    },
  }
}

function evidenceSummary(v: unknown): RunEvidenceSummary | undefined {
  if (!isObject(v)) return undefined
  return {
    testedChecks: stringList(v.testedChecks),
    untestedNote: optString(v.untestedNote),
    uncertainItems: stringList(v.uncertainItems),
    limitations: stringList(v.limitations),
    escalationReason: optString(v.escalationReason),
    cancellationReason: optString(v.cancellationReason),
    failureReason: optString(v.failureReason),
  }
}

const OBSERVABILITY_STAGES: readonly ObservabilityStage[] = [
  'intake',
  'authorization',
  'reproduction',
  'generation',
  'validation',
  'recovery',
  'lease',
  'cancellation',
  'evidence',
  'git',
  'publication',
  'failure',
]

const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  'infrastructure',
  'reproduction',
  'generation',
  'validation',
  'security',
  'authorization',
  'git',
  'github',
  'recovery',
  'cancellation',
  'unclassified',
]

const LEASE_TRANSITIONS: readonly LeaseObservabilityEntry['transition'][] = [
  'acquired',
  'renewed',
  'expired',
  'reclaimed',
  'fenced',
  'released',
]

const COMPLETENESS_VALUES: readonly ValidationCompleteness[] = ['complete', 'partial', 'unknown']

function optInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null
}

function runObservabilitySummary(v: unknown): RunObservabilitySummary | undefined {
  if (!isObject(v)) return undefined

  const rawTimeline = Array.isArray(v.timeline) ? v.timeline : []
  const timeline: CanonicalTimelineEntry[] = []
  for (const item of rawTimeline) {
    if (
      !isObject(item) ||
      !isString(item.id) ||
      !isString(item.occurredAt) ||
      !isCount(item.sequence) ||
      !OBSERVABILITY_STAGES.includes(item.stage as ObservabilityStage) ||
      !isString(item.canonicalType) ||
      !isString(item.rawType) ||
      !isString(item.summary) ||
      (item.provenance !== 'recorded_event' && item.provenance !== 'inferred_state')
    ) {
      continue
    }
    const failCat = FAILURE_CATEGORIES.includes(item.failureCategory as FailureCategory)
      ? (item.failureCategory as FailureCategory)
      : null
    timeline.push({
      id: item.id,
      occurredAt: item.occurredAt,
      sequence: item.sequence,
      stage: item.stage as ObservabilityStage,
      canonicalType: item.canonicalType as CanonicalLifecycleEventType,
      rawType: item.rawType,
      summary: item.summary,
      provenance: item.provenance as TimelineProvenance,
      correlationId: optString(item.correlationId),
      attemptNumber: optInt(item.attemptNumber),
      failureCategory: failCat,
    })
  }

  const rawLeaseEvents = Array.isArray(v.leaseEvents) ? v.leaseEvents : []
  const leaseEvents: LeaseObservabilityEntry[] = []
  for (const item of rawLeaseEvents) {
    if (
      !isObject(item) ||
      !isString(item.occurredAt) ||
      !LEASE_TRANSITIONS.includes(item.transition as LeaseObservabilityEntry['transition'])
    ) {
      continue
    }
    leaseEvents.push({
      occurredAt: item.occurredAt,
      transition: item.transition as LeaseObservabilityEntry['transition'],
      workerId: optString(item.workerId),
      leaseGeneration: optInt(item.leaseGeneration),
      recoveryCount: optInt(item.recoveryCount),
      detail: optString(item.detail),
    })
  }

  const rawVal = isObject(v.validation) ? v.validation : {}
  const validation: ValidationTelemetrySummary = {
    stages: Array.isArray(rawVal.stages) ? stringList(rawVal.stages) : [],
    total: optInt(rawVal.total),
    passed: optInt(rawVal.passed),
    failed: optInt(rawVal.failed),
    skipped: optInt(rawVal.skipped),
    durationMs: optInt(rawVal.durationMs),
    environment: optString(rawVal.environment),
    completeness: COMPLETENESS_VALUES.includes(rawVal.completeness as ValidationCompleteness)
      ? (rawVal.completeness as ValidationCompleteness)
      : 'unknown',
    failureSummary: optString(rawVal.failureSummary),
  }

  const rawGit = isObject(v.gitPublication) ? v.gitPublication : {}
  const gitPublication: GitPublicationTelemetry = {
    branch: optString(rawGit.branch),
    patchApplied: rawGit.patchApplied === true,
    commitCreated: rawGit.commitCreated === true,
    pushedHeadSha: optString(rawGit.pushedHeadSha),
    remoteReconciled: rawGit.remoteReconciled === true,
    prNumber: isCount(rawGit.prNumber) && rawGit.prNumber > 0 ? rawGit.prNumber : null,
    prUrl: httpsUrl(rawGit.prUrl),
    operations: Array.isArray(rawGit.operations) ? stringList(rawGit.operations) : [],
    failures: Array.isArray(rawGit.failures) ? stringList(rawGit.failures) : [],
  }

  const rawFail = isObject(v.failureClassification) ? v.failureClassification : null
  const failureClassification: FailureClassification | null =
    rawFail && FAILURE_CATEGORIES.includes(rawFail.category as FailureCategory)
      ? {
          category: rawFail.category as FailureCategory,
          confidence:
            rawFail.confidence === 'high' ||
            rawFail.confidence === 'medium' ||
            rawFail.confidence === 'low'
              ? rawFail.confidence
              : 'low',
          uncertain: rawFail.uncertain === true,
          summary: optString(rawFail.summary),
          evidenceSources: Array.isArray(rawFail.evidenceSources)
            ? stringList(rawFail.evidenceSources)
            : [],
        }
      : null

  return {
    correlationId: optString(v.correlationId),
    timeline,
    leaseEvents,
    validation,
    gitPublication,
    failureClassification,
    modelRetries: isCount(v.modelRetries) ? v.modelRetries : 0,
    modelFailureClass: optString(v.modelFailureClass),
  }
}

export function runDetail(body: unknown): ApiRunDetail {
  if (!isObject(body) || !Array.isArray(body.auditEvents)) throw new BadResponseError('run detail')
  const worker = workerLease(body.worker)
  const triage = triageEvidence(body.triage)
  const patchAttempts = patchAttemptSummaryList(body.patchAttempts)
  const hitlDecisions = hitlDecisionRecordList(body.hitlDecisions)
  const usage = runUsageSummary(body.usage)
  const evidence = evidenceSummary(body.evidenceSummary)
  const observability = runObservabilitySummary(body.observability)
  return {
    run: runSummary(body.run),
    auditEvents: body.auditEvents.map(auditEvent),
    // An API from before these fields existed sends none of them: no results, no PR, no patch.
    sandboxResults: Array.isArray(body.sandboxResults)
      ? body.sandboxResults.map(sandboxResult)
      : [],
    prPublication: prPublication(body.prPublication),
    latestPatch: latestPatch(body.latestPatch),
    ...(worker !== undefined ? { worker } : {}),
    ...(triage !== undefined ? { triage } : {}),
    ...(patchAttempts !== undefined ? { patchAttempts } : {}),
    ...(hitlDecisions !== undefined ? { hitlDecisions } : {}),
    ...(usage !== undefined ? { usage } : {}),
    ...(evidence !== undefined ? { evidenceSummary: evidence } : {}),
    ...(observability !== undefined ? { observability } : {}),
  }
}

export function hitlDecisionResult(body: unknown): HitlDecisionResult {
  if (
    !isObject(body) ||
    !isString(body.decisionId) ||
    !HITL_ACTIONS.includes(body.action as HitlDecisionAction) ||
    !isString(body.runId)
  ) {
    throw new BadResponseError('HITL decision')
  }
  return {
    decisionId: body.decisionId,
    action: body.action as HitlDecisionAction,
    runId: body.runId,
  }
}

export function createdRun(body: unknown): RunSummary {
  if (!isObject(body)) throw new BadResponseError('run')
  return runSummary(body.run)
}

export function repositoryList(body: unknown): Repository[] {
  if (!isObject(body) || !Array.isArray(body.repositories)) {
    throw new BadResponseError('repository list')
  }
  return body.repositories.map((r) => {
    if (!isObject(r) || !isString(r.id) || !isString(r.owner) || !isString(r.name)) {
      throw new BadResponseError('repository')
    }
    return {
      id: r.id,
      owner: r.owner,
      name: r.name,
      defaultBranch: isString(r.defaultBranch) ? r.defaultBranch : 'main',
    }
  })
}

// The three patterns below mirror `GithubOwnerSchema`, `GithubRepoNameSchema` and the install
// URL pattern in contract/src/index.ts. Main cannot import the contract package (it would pull
// zod into the bundle), so the shapes are restated here and a test holds the two together.
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
const GITHUB_REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/
const GITHUB_INSTALL_URL =
  /^https:\/\/github\.com\/apps\/([a-z0-9]+(?:-[a-z0-9]+)*)\/installations\/new$/
const GITHUB_APP_SLUG_MAX_LENGTH = 100
const BRANCH_MAX_LENGTH = 1024

/**
 * The owner and name of one GitHub repository, as the renderer typed them. They go into a query
 * string, so anything that is not a single owner and a single repository name is refused here.
 */
export function githubRepositoryRef(
  owner: unknown,
  name: unknown,
): { owner: string; name: string } {
  if (
    typeof owner !== 'string' ||
    typeof name !== 'string' ||
    !GITHUB_OWNER.test(owner) ||
    !GITHUB_REPO_NAME.test(name) ||
    name.toLowerCase().endsWith('.git')
  ) {
    throw new Error('Enter a repository as owner/name.')
  }
  return { owner, name }
}

/**
 * The page GET /github/install names. Main hands this URL to the operating system, so only the
 * GitHub Apps install shape gets through: https, github.com, one App slug, nothing after it.
 */
export function githubInstallUrl(body: unknown): { url: string; appSlug: string } {
  const url = isObject(body) ? body.url : undefined
  const match = typeof url === 'string' ? GITHUB_INSTALL_URL.exec(url) : null
  const appSlug = match?.[1]
  if (typeof url !== 'string' || appSlug === undefined) {
    throw new BadResponseError('GitHub App install link')
  }
  if (appSlug.length > GITHUB_APP_SLUG_MAX_LENGTH) {
    throw new BadResponseError('GitHub App install link')
  }
  return { url, appSlug }
}

export function installationStatus(body: unknown): GithubInstallationStatus {
  if (
    !isObject(body) ||
    typeof body.owner !== 'string' ||
    typeof body.name !== 'string' ||
    !GITHUB_OWNER.test(body.owner) ||
    !GITHUB_REPO_NAME.test(body.name) ||
    !isString(body.defaultBranch) ||
    body.defaultBranch.length > BRANCH_MAX_LENGTH
  ) {
    throw new BadResponseError('installation status')
  }
  return { owner: body.owner, name: body.name, defaultBranch: body.defaultBranch }
}

export function user(body: unknown): ApiUser {
  const u = isObject(body) ? body.user : undefined
  if (!isObject(u) || !isString(u.id) || !isString(u.username)) throw new BadResponseError('user')
  const name = isString(u.name) ? u.name.trim() : ''
  return {
    id: u.id,
    username: u.username,
    name: name.length > 0 ? name : u.username,
    email: isString(u.email) ? u.email : null,
    providers: Array.isArray(u.providers) ? u.providers.filter(isString) : [],
    ...(isString(u.githubLogin) && /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i.test(u.githubLogin)
      ? { githubLogin: u.githubLogin }
      : {}),
    ...(Array.isArray(u.githubAccountIds)
      ? {
          githubAccountIds: u.githubAccountIds.filter(
            (id): id is string => isString(id) && /^\d+$/.test(id),
          ),
        }
      : {}),
  }
}

export function settings(body: unknown): UserSettings {
  if (!isObject(body) || typeof body.autoMerge !== 'boolean') throw new BadResponseError('settings')
  return { autoMerge: body.autoMerge }
}

export interface CliLoginStart {
  loginId: string
  pollSecret: string
  beginPath: string
  userCode: string
}

export function cliLoginStart(body: unknown): CliLoginStart {
  if (
    !isObject(body) ||
    !isString(body.loginId) ||
    !isString(body.pollSecret) ||
    !isString(body.userCode) ||
    !isString(body.beginPath) ||
    !body.beginPath.startsWith('/auth/github/cli/begin?')
  ) {
    throw new BadResponseError('sign-in response')
  }
  return {
    loginId: body.loginId,
    pollSecret: body.pollSecret,
    beginPath: body.beginPath,
    userCode: body.userCode,
  }
}

/** The `error` string the API puts in a JSON failure, if it sent one. */
export function apiErrorMessage(body: unknown): string | null {
  if (!isObject(body) || !isString(body.error)) return null
  return body.error.slice(0, 300)
}

/** The short reference the API logs a failure under, to quote when reporting it. */
export function apiErrorReference(body: unknown): string | null {
  if (!isObject(body) || typeof body.reference !== 'string') return null
  return /^[0-9a-f]{8}$/.test(body.reference) ? body.reference : null
}

export function isPending(body: unknown): boolean {
  return isObject(body) && body.status === 'pending'
}

export function sessionToken(body: unknown): string | null {
  if (!isObject(body) || !isString(body.token)) return null
  // Same alphabet the API's auth middleware accepts.
  return /^[A-Za-z0-9_-]{1,512}$/.test(body.token) ? body.token : null
}
