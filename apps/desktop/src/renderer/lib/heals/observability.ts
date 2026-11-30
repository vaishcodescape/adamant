import { type RunObservabilitySummary } from '@adamant/desktop-contract'

export interface ObservabilityDigest {
  readonly correlationId: string | null
  readonly completenessLabel: 'Complete' | 'Partial' | 'Unknown'
  readonly completenessVariant: 'success' | 'warning' | 'muted'
  readonly validationCountsLabel: string
  readonly validationStagesLabel: string
  readonly validationEnvironment: string | null
  readonly validationDurationLabel: string | null
  readonly validationFailureSummary: string | null
  readonly failureCategoryLabel: string | null
  readonly failureUncertain: boolean
  readonly failureSummary: string | null
  readonly modelRetries: number
  readonly modelFailureClass: string | null
  readonly gitBranch: string | null
  readonly gitStepLabel: string
  readonly gitPrLabel: string | null
  readonly gitFailures: readonly string[]
  readonly leaseCount: number
  readonly latestLeaseLabel: string | null
  readonly recordedCount: number
  readonly inferredCount: number
  readonly recentTimeline: RunObservabilitySummary['timeline']
}

export function buildObservabilityDigest(
  obs: RunObservabilitySummary | undefined,
): ObservabilityDigest | null {
  if (!obs) return null

  const { validation, gitPublication, failureClassification, timeline, leaseEvents } = obs
  const completenessLabel =
    validation.completeness === 'complete'
      ? 'Complete'
      : validation.completeness === 'partial'
        ? 'Partial'
        : 'Unknown'
  const completenessVariant =
    validation.completeness === 'complete'
      ? 'success'
      : validation.completeness === 'partial'
        ? 'warning'
        : 'muted'

  const hasCounts =
    validation.passed !== null ||
    validation.failed !== null ||
    validation.skipped !== null ||
    validation.total !== null

  const validationCountsLabel = hasCounts
    ? `${validation.passed ?? 0} passed · ${validation.failed ?? 0} failed · ${validation.skipped ?? 0} skipped` +
      (validation.total !== null ? ` (${validation.total} total)` : '')
    : 'Counts unavailable'

  const validationStagesLabel =
    validation.stages.length > 0 ? validation.stages.join(' -> ') : 'No recorded stages'

  const validationDurationLabel =
    validation.durationMs !== null
      ? validation.durationMs >= 1000
        ? `${(validation.durationMs / 1000).toFixed(1)}s`
        : `${validation.durationMs}ms`
      : null

  const recordedCount = timeline.filter((item) => item.provenance === 'recorded_event').length
  const inferredCount = timeline.length - recordedCount

  const latestLease = leaseEvents.at(-1)
  const latestLeaseLabel = latestLease
    ? `${latestLease.transition}${latestLease.workerId ? ` (${latestLease.workerId})` : ''}${latestLease.leaseGeneration !== null ? ` gen ${latestLease.leaseGeneration}` : ''}`
    : null

  const gitParts = [
    gitPublication.patchApplied ? 'patch applied' : 'no patch',
    gitPublication.commitCreated ? 'commit created' : 'no commit',
    gitPublication.remoteReconciled ? 'remote reconciled' : 'remote unverified',
  ]

  const gitPrLabel =
    gitPublication.prNumber !== null
      ? `PR #${gitPublication.prNumber}`
      : gitPublication.failures.length > 0
        ? 'Publication failed'
        : null

  return {
    correlationId: obs.correlationId,
    completenessLabel,
    completenessVariant,
    validationCountsLabel,
    validationStagesLabel,
    validationEnvironment: validation.environment,
    validationDurationLabel,
    validationFailureSummary: validation.failureSummary,
    failureCategoryLabel: failureClassification
      ? failureClassification.uncertain
        ? `${failureClassification.category} (uncertain)`
        : failureClassification.category
      : null,
    failureUncertain: failureClassification?.uncertain === true,
    failureSummary: failureClassification?.summary ?? null,
    modelRetries: obs.modelRetries,
    modelFailureClass: obs.modelFailureClass,
    gitBranch: gitPublication.branch,
    gitStepLabel: gitParts.join(' · '),
    gitPrLabel,
    gitFailures: gitPublication.failures,
    leaseCount: leaseEvents.length,
    latestLeaseLabel,
    recordedCount,
    inferredCount,
    recentTimeline: timeline.slice(-6).reverse(),
  }
}
