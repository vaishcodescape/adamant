import {
  externalUrl,
  type ApiRunDetail,
  type HitlDecisionRecord,
  type LatestPatch,
  type Repository,
  type RunKind,
  type RunStatus,
  type RunTriageEvidence,
  type ValidationCompleteness,
} from '@adamant/desktop-contract'
import { HEAL_STATUS_LABEL, SANDBOX_VERDICT_LABEL } from '@/components/heals/heal-status'
import { pullRequestStateLabel } from '@/components/heals/heal-timeline'
import { buildObservabilityDigest } from '@/lib/heals/observability'
import {
  buildSupervisionOverview,
  formatUsageCostDisplay,
  getAvailableControls,
  type AvailableRunControls,
} from '@/lib/heals/supervision'

/** Maximum patch footprint aligned with Adamant bounded-patch policy (`D-02` / `patch-policy.ts`). */
export const REVIEW_BOUNDED_MAX_FILES = 3
export const REVIEW_BOUNDED_MAX_LINES = 150

/**
 * High-signal protected path patterns checked in diffs for reviewer security awareness.
 * Mirrors the protected categories enforced on the server in `server/agent/patch-policy.ts`.
 */
const PROTECTED_REVIEW_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: 'CI workflow/action', re: /^\.github\/(workflows|actions)\// },
  {
    label: 'Test/lint runner config',
    re: /(^|\/)(vitest|jest|playwright|cypress|karma|eslint|prettier)\.config\.|(^|\/)tsconfig(\.[\w-]+)?\.json$/,
  },
  { label: 'Registry config', re: /(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pypirc)$/ },
  { label: 'Lockfile / dependency manifest', re: /(^|\/)(pnpm-lock\.yaml|package-lock\.json)$/ },
]

export type ReviewLimitationSeverity = 'critical' | 'warning' | 'info'

export interface ReviewLimitationItem {
  readonly id: string
  readonly severity: ReviewLimitationSeverity
  readonly label: string
  readonly detail: string
}

export interface ReviewCorrelatedAttempt {
  readonly key: string
  readonly attemptNumber: number
  readonly label: string
  readonly candidateHash: string | null
  readonly outcome: string
  readonly verdict: 'pass' | 'fail' | 'timeout' | 'error' | null
  readonly verdictLabel: string
  readonly exitCode: number | null
  readonly durationMs: number | null
  readonly commands: readonly string[]
  readonly failureReason: string | null
  readonly artifactRef: string | null
  readonly createdAt: string
}

export interface ReviewPatchFileSummary {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly protectedCategory: string | null
}

export interface ReviewPacket {
  readonly originalFailure: {
    readonly runId: string
    readonly repositoryLabel: string
    readonly branch: string
    readonly sourceSha: string
    readonly shortSha: string
    readonly triage: RunTriageEvidence | null
    readonly failureReason: string | null
    readonly escalationReason: string | null
    readonly cancellationReason: string | null
  }
  readonly reproductionEvidence: {
    readonly status: 'reproduced' | 'not_reproduced' | 'inconclusive' | 'unrecorded'
    readonly label: string
    readonly provenanceLabel: 'Sandbox Container' | 'Local Workstation' | 'Unrecorded'
    readonly baselineAttempt: ReviewCorrelatedAttempt | null
    readonly note: string
  }
  readonly candidateAttempts: readonly ReviewCorrelatedAttempt[]
  readonly patchDiff: {
    readonly present: boolean
    readonly fileCount: number
    readonly addedLines: number
    readonly removedLines: number
    readonly totalChangedLines: number
    readonly truncated: boolean
    readonly boundedFilesLimit: number
    readonly boundedLinesLimit: number
    readonly withinBoundedLimits: boolean
    readonly protectedFilesTouched: readonly ReviewPatchFileSummary[]
    readonly files: readonly ReviewPatchFileSummary[]
  }
  readonly validationResults: {
    readonly completeness: ValidationCompleteness
    readonly completenessLabel: 'Complete' | 'Partial' | 'Unknown'
    readonly provenanceLabel: string
    readonly total: number | null
    readonly passed: number | null
    readonly failed: number | null
    readonly skipped: number | null
    readonly stages: readonly string[]
    readonly environment: string | null
    readonly durationMs: number | null
    readonly failureSummary: string | null
    readonly testedChecks: readonly string[]
  }
  readonly securityResults: {
    readonly kind: RunKind
    readonly policyLabel: string
    readonly autoMergeAllowed: false
    readonly hasUntestedCandidate: boolean
    readonly protectedPathsClean: boolean
    readonly protectedPathCount: number
    readonly provenanceNotes: readonly string[]
  }
  readonly limitations: readonly ReviewLimitationItem[]
  readonly finalPr: {
    readonly present: boolean
    readonly number: number | null
    readonly url: string | null
    readonly headSha: string | null
    readonly branch: string
    readonly stateLabel: string | null
  }
  readonly reviewStatus: {
    readonly status: RunStatus
    readonly statusLabel: string
    readonly runVersion: number
    readonly recoveryCount: number
    readonly workerStateLabel: string
    readonly correlationId: string | null
    readonly costLabel: string
    readonly costDetail: string
    readonly awaitingHumanDecision: boolean
    readonly controls: AvailableRunControls
    readonly decisions: readonly HitlDecisionRecord[]
    readonly latestDecision: HitlDecisionRecord | null
  }
}

function detectProtectedCategory(path: string): string | null {
  for (const pattern of PROTECTED_REVIEW_PATTERNS) {
    if (pattern.re.test(path)) return pattern.label
  }
  return null
}

/** Computes file counts, deltas, bounded-policy check, and protected-path posture for a patch. */
export function summarizeReviewPatch(patch: LatestPatch | null): ReviewPacket['patchDiff'] {
  const rawFiles = patch?.files ?? []
  const files: ReviewPatchFileSummary[] = rawFiles.map((f) => ({
    path: f.path,
    additions: f.additions,
    deletions: f.deletions,
    protectedCategory: detectProtectedCategory(f.path),
  }))
  const addedLines = files.reduce((sum, f) => sum + f.additions, 0)
  const removedLines = files.reduce((sum, f) => sum + f.deletions, 0)
  const totalChangedLines = addedLines + removedLines
  const protectedFilesTouched = files.filter((f) => f.protectedCategory !== null)
  return {
    present: patch !== null,
    fileCount: files.length,
    addedLines,
    removedLines,
    totalChangedLines,
    truncated: patch?.truncated ?? false,
    boundedFilesLimit: REVIEW_BOUNDED_MAX_FILES,
    boundedLinesLimit: REVIEW_BOUNDED_MAX_LINES,
    withinBoundedLimits:
      files.length <= REVIEW_BOUNDED_MAX_FILES && totalChangedLines <= REVIEW_BOUNDED_MAX_LINES,
    protectedFilesTouched,
    files,
  }
}

/**
 * Merges `sandboxResults` and `patchAttempts` into chronological attempt entries so reviewers can
 * inspect Baseline (Attempt 0) and Candidate Attempts (1..N) in one correlated sequence.
 */
export function buildCorrelatedAttempts(detail: ApiRunDetail): ReviewCorrelatedAttempt[] {
  const patchByNum = new Map<number, NonNullable<ApiRunDetail['patchAttempts']>[number]>()
  for (const attempt of detail.patchAttempts ?? []) {
    patchByNum.set(attempt.attemptNumber, attempt)
  }

  const sandboxByNum = new Map<number, ApiRunDetail['sandboxResults']>()
  for (const result of detail.sandboxResults) {
    const existing = sandboxByNum.get(result.attempt) ?? []
    sandboxByNum.set(result.attempt, [...existing, result])
  }

  const attemptNums = new Set<number>([...patchByNum.keys(), ...sandboxByNum.keys()])
  const sortedNums = Array.from(attemptNums).sort((a, b) => a - b)

  const rows: ReviewCorrelatedAttempt[] = []
  for (const num of sortedNums) {
    const patchAttempt = patchByNum.get(num)
    const sandboxes = sandboxByNum.get(num) ?? []

    if (sandboxes.length === 0 && patchAttempt) {
      rows.push({
        key: `patch:${patchAttempt.id}`,
        attemptNumber: num,
        label: num === 0 ? 'Baseline (attempt 0)' : `Attempt ${num}`,
        candidateHash: patchAttempt.candidateHash || null,
        outcome: patchAttempt.outcome,
        verdict: null,
        verdictLabel:
          patchAttempt.outcome === 'pending'
            ? 'Pending sandbox'
            : patchAttempt.outcome === 'error'
              ? 'Error'
              : patchAttempt.outcome === 'failed'
                ? 'Rejected / Failed'
                : 'Passed',
        exitCode: null,
        durationMs: null,
        commands: [],
        failureReason: patchAttempt.failureReason,
        artifactRef: null,
        createdAt: patchAttempt.createdAt,
      })
      continue
    }

    for (let idx = 0; idx < sandboxes.length; idx += 1) {
      const sb = sandboxes[idx]
      if (!sb) continue
      const attachPatch = idx === sandboxes.length - 1 ? patchAttempt : undefined
      rows.push({
        key: `sb:${num}:${sb.createdAt}:${idx}`,
        attemptNumber: num,
        label:
          num === 0
            ? 'Baseline (attempt 0)'
            : sandboxes.length > 1
              ? `Attempt ${num} (run ${idx + 1})`
              : `Attempt ${num}`,
        candidateHash: sb.candidateHash ?? attachPatch?.candidateHash ?? null,
        outcome: attachPatch?.outcome ?? sb.verdict,
        verdict: sb.verdict,
        verdictLabel: SANDBOX_VERDICT_LABEL[sb.verdict],
        exitCode: sb.exitCode ?? null,
        durationMs: sb.durationMs,
        commands: sb.commands ?? [],
        failureReason: attachPatch?.failureReason ?? null,
        artifactRef: sb.artifactRef ?? null,
        createdAt: sb.createdAt,
      })
    }
  }

  return rows
}

/**
 * Pure builder for the 9-facet E11 reviewer experience packet over existing `ApiRunDetail` fields.
 * Never fabricates missing evidence, metrics, costs, or test coverage.
 */
export function buildReviewPacket(
  detail: ApiRunDetail,
  repository: Pick<Repository, 'owner' | 'name'> | null | undefined,
  visibleKind?: RunKind | null,
): ReviewPacket {
  const kind = visibleKind ?? detail.run.kind ?? 'ci'
  const overview = buildSupervisionOverview(detail, repository)
  const obsDigest = buildObservabilityDigest(detail.observability)
  const costDisplay = formatUsageCostDisplay(detail.usage)
  const controls = getAvailableControls(detail)
  const correlated = buildCorrelatedAttempts(detail)
  const baselineAttempt = correlated.find((item) => item.attemptNumber === 0) ?? null

  const patchSummary = summarizeReviewPatch(detail.latestPatch)
  const protectedFilesTouched = patchSummary.protectedFilesTouched

  let reproStatus: ReviewPacket['reproductionEvidence']['status'] = 'unrecorded'
  let reproLabel = 'Not recorded'
  let reproNote = 'No baseline reproduction result was persisted for this run.'
  if (baselineAttempt) {
    if (baselineAttempt.verdict === 'fail') {
      reproStatus = 'reproduced'
      reproLabel = 'Baseline failure reproduced'
      reproNote = `Attempt 0 failed in sandbox${baselineAttempt.exitCode !== null ? ` (exit ${baselineAttempt.exitCode})` : ''}, confirming the reported bug.`
    } else if (baselineAttempt.verdict === 'pass') {
      reproStatus = 'not_reproduced'
      reproLabel = 'Baseline passed (not reproduced)'
      reproNote = 'Baseline checks passed during reproduction, so the failure was not reproduced.'
    } else {
      reproStatus = 'inconclusive'
      reproLabel = 'Reproduction inconclusive'
      reproNote = `Baseline execution ended with '${baselineAttempt.verdictLabel}' rather than a clean reproduction.`
    }
  } else if (detail.triage) {
    reproStatus = 'inconclusive'
    reproLabel = 'Log triage only (no baseline sandbox run)'
    reproNote =
      'Structured log triage was captured, but no attempt 0 sandbox execution record is attached.'
  }

  const provenanceLabel: ReviewPacket['reproductionEvidence']['provenanceLabel'] =
    detail.run.execution === 'local'
      ? 'Local Workstation'
      : baselineAttempt !== null || detail.sandboxResults.length > 0
        ? 'Sandbox Container'
        : 'Unrecorded'

  const val = detail.observability?.validation
  const completeness: ValidationCompleteness =
    val?.completeness ??
    (detail.evidenceSummary?.untestedNote
      ? 'partial'
      : detail.sandboxResults.some((r) => r.attempt > 0 && r.verdict === 'pass')
        ? 'complete'
        : 'unknown')
  const completenessLabel =
    completeness === 'complete' ? 'Complete' : completeness === 'partial' ? 'Partial' : 'Unknown'

  const validationProvenanceLabel =
    detail.run.execution === 'local'
      ? 'Local workstation runner (telemetry synced to API)'
      : val?.environment
        ? `Container sandbox (${val.environment})`
        : detail.sandboxResults.length > 0
          ? 'Sealed sandbox container'
          : 'No sandbox telemetry recorded'

  const limitations: ReviewLimitationItem[] = []
  if (overview.hasUntestedCandidate) {
    limitations.push({
      id: 'untested-candidate',
      severity: 'critical',
      label: 'Untested or unverified candidate',
      detail:
        overview.evidenceSummary?.untestedNote ??
        'A generated candidate or security oracle check did not complete clean verification.',
    })
  }
  if (
    detail.run.status === 'failed' ||
    detail.run.status === 'report_only' ||
    detail.run.status === 'changes_requested' ||
    detail.run.status === 'aborted'
  ) {
    limitations.push({
      id: `run-status-${detail.run.status}`,
      severity: detail.run.status === 'failed' ? 'critical' : 'warning',
      label:
        detail.run.status === 'report_only'
          ? 'Unsupported / Report-only outcome'
          : `Outcome: ${HEAL_STATUS_LABEL[detail.run.status]}`,
      detail:
        overview.failureReason ??
        overview.cancellationReason ??
        overview.escalationReason ??
        (detail.run.status === 'report_only'
          ? 'Run ended in report-only mode (unsupported repository/toolchain scope or non-reproducible failure); no mergeable fix was produced.'
          : `Run is in '${detail.run.status}' state and did not complete automated mergeable validation.`),
    })
  }
  if (completeness !== 'complete') {
    limitations.push({
      id: `validation-${completeness}`,
      severity: completeness === 'partial' ? 'warning' : 'info',
      label: `Validation completeness: ${completenessLabel}`,
      detail:
        overview.evidenceSummary?.untestedNote ??
        'Some checks were skipped, timed out, or did not report full structured test counts.',
    })
  }
  if ((val?.skipped ?? 0) > 0) {
    limitations.push({
      id: 'skipped-tests',
      severity: 'warning',
      label: `${val?.skipped} skipped test(s) reported`,
      detail: 'Skipped tests remain excluded from assertions and require manual verification.',
    })
  }
  if (detail.observability?.failureClassification?.uncertain) {
    limitations.push({
      id: 'uncertain-failure-class',
      severity: 'warning',
      label: `Failure class uncertain (${detail.observability.failureClassification.category})`,
      detail:
        detail.observability.failureClassification.summary ??
        'Conflicting or sparse evidence prevented high-confidence failure classification.',
    })
  }
  if (protectedFilesTouched.length > 0) {
    limitations.push({
      id: 'protected-files-touched',
      severity: 'critical',
      label: `Protected files modified (${protectedFilesTouched.length})`,
      detail: `Patch touches sensitive paths: ${protectedFilesTouched.map((f) => f.path).join(', ')}.`,
    })
  }
  if (detail.latestPatch?.truncated) {
    limitations.push({
      id: 'patch-truncated',
      severity: 'warning',
      label: 'Patch diff truncated in preview',
      detail: 'The full diff exceeded API preview limits; inspect the pull request on GitHub.',
    })
  }
  if (!detail.usage || detail.usage.cost.status !== 'estimated') {
    limitations.push({
      id: 'cost-unavailable',
      severity: 'info',
      label: `Model cost: ${costDisplay.label}`,
      detail: costDisplay.detail,
    })
  }
  if (overview.evidenceSummary) {
    for (const item of overview.evidenceSummary.uncertainItems) {
      limitations.push({
        id: `uncertain:${item.slice(0, 32)}`,
        severity: 'warning',
        label: 'Telemetry uncertainty',
        detail: item,
      })
    }
    for (const item of overview.evidenceSummary.limitations) {
      if (!limitations.some((existing) => existing.detail === item)) {
        limitations.push({
          id: `limitation:${item.slice(0, 32)}`,
          severity: 'info',
          label: 'Scope limitation',
          detail: item,
        })
      }
    }
  }

  const prUrl = detail.prPublication ? externalUrl(detail.prPublication.url) : null
  const decisions = detail.hitlDecisions ?? []
  const latestDecision = decisions.at(-1) ?? null

  return {
    originalFailure: {
      runId: overview.runId,
      repositoryLabel: overview.repositoryLabel,
      branch: detail.run.targetBranch,
      sourceSha: detail.run.sourceSha,
      shortSha: overview.shortSha,
      triage: detail.triage ?? null,
      failureReason: overview.failureReason,
      escalationReason: overview.escalationReason,
      cancellationReason: overview.cancellationReason,
    },
    reproductionEvidence: {
      status: reproStatus,
      label: reproLabel,
      provenanceLabel,
      baselineAttempt,
      note: reproNote,
    },
    candidateAttempts: correlated,
    patchDiff: patchSummary,
    validationResults: {
      completeness,
      completenessLabel,
      provenanceLabel: validationProvenanceLabel,
      total: val?.total ?? null,
      passed: val?.passed ?? null,
      failed: val?.failed ?? null,
      skipped: val?.skipped ?? null,
      stages: val?.stages ?? [],
      environment: val?.environment ?? null,
      durationMs: val?.durationMs ?? null,
      failureSummary: val?.failureSummary ?? null,
      testedChecks: overview.evidenceSummary?.testedChecks ?? [],
    },
    securityResults: {
      kind,
      policyLabel:
        kind === 'security' || kind === 'cd'
          ? 'Mandatory human review gate (no auto-merge)'
          : 'Human supervision & bounded-patch gate',
      autoMergeAllowed: false,
      hasUntestedCandidate: overview.hasUntestedCandidate,
      protectedPathsClean: protectedFilesTouched.length === 0,
      protectedPathCount: protectedFilesTouched.length,
      provenanceNotes: [
        'Diagnostics and repair plan pass through secret redaction prior to PR publication.',
        protectedFilesTouched.length === 0
          ? 'Changed files do not touch protected CI, test-runner, or registry configuration paths.'
          : `${protectedFilesTouched.length} changed file(s) fall under protected repository configuration categories.`,
      ],
    },
    limitations,
    finalPr: {
      present: detail.prPublication !== null,
      number: detail.prPublication?.number ?? null,
      url: prUrl,
      headSha: detail.prPublication?.headSha ?? null,
      branch: detail.run.targetBranch,
      stateLabel: detail.prPublication ? pullRequestStateLabel(detail.run.status) : null,
    },
    reviewStatus: {
      status: detail.run.status,
      statusLabel: HEAL_STATUS_LABEL[detail.run.status],
      runVersion: detail.run.version,
      recoveryCount: overview.recoveryCount,
      workerStateLabel: overview.workerStateLabel,
      correlationId: obsDigest?.correlationId ?? null,
      costLabel: costDisplay.label,
      costDetail: costDisplay.detail,
      awaitingHumanDecision:
        detail.run.status === 'awaiting_hitl' || detail.run.status === 'changes_requested',
      controls,
      decisions,
      latestDecision,
    },
  }
}
