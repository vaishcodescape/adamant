import { z } from 'zod'

export const OBSERVABILITY_STAGES = [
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
] as const

export const ObservabilityStageSchema = z.enum(OBSERVABILITY_STAGES)
export type ObservabilityStage = z.infer<typeof ObservabilityStageSchema>

export const CANONICAL_LIFECYCLE_EVENTS = [
  'incident.received',
  'repository.authorized',
  'repository.denied',
  'baseline.reproduction_started',
  'baseline.reproduced',
  'baseline.not_reproduced',
  'baseline.unfixable',
  'candidate.generation_started',
  'candidate.generated',
  'candidate.rejected',
  'validation.started',
  'validation.passed',
  'validation.failed',
  'validation.interrupted',
  'recovery.reclaimed',
  'recovery.resumed',
  'recovery.deferred',
  'lease.acquired',
  'lease.renewed',
  'lease.expired',
  'lease.released',
  'lease.fenced',
  'run.cancelled',
  'run.escalated',
  'evidence.generated',
  'evidence.recorded',
  'git.operation',
  'git.commit_created',
  'git.pushed',
  'git.remote_diverged',
  'pr.opened',
  'pr.updated',
  'pr.reconciled',
  'pr.merged',
  'pr.awaiting_review',
  'pr.publication_failed',
  'run.failed',
] as const

export const CanonicalLifecycleEventTypeSchema = z.enum(CANONICAL_LIFECYCLE_EVENTS)
export type CanonicalLifecycleEventType = z.infer<typeof CanonicalLifecycleEventTypeSchema>

export const FAILURE_CATEGORIES = [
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
] as const

export const FailureCategorySchema = z.enum(FAILURE_CATEGORIES)
export type FailureCategory = z.infer<typeof FailureCategorySchema>

export const TimelineProvenanceSchema = z.enum(['recorded_event', 'inferred_state'])
export type TimelineProvenance = z.infer<typeof TimelineProvenanceSchema>

export const CanonicalTimelineEntrySchema = z
  .object({
    id: z.string().min(1).max(160),
    occurredAt: z.string().datetime({ offset: true }),
    sequence: z.number().int().nonnegative(),
    stage: ObservabilityStageSchema,
    canonicalType: CanonicalLifecycleEventTypeSchema,
    rawType: z.string().min(1).max(160),
    summary: z.string().min(1).max(1000),
    provenance: TimelineProvenanceSchema,
    correlationId: z.string().max(128).nullable(),
    attemptNumber: z.number().int().nonnegative().nullable(),
    failureCategory: FailureCategorySchema.nullable(),
  })
  .strict()

export type CanonicalTimelineEntry = z.infer<typeof CanonicalTimelineEntrySchema>

export const LeaseObservabilityEntrySchema = z
  .object({
    occurredAt: z.string().datetime({ offset: true }),
    transition: z.enum(['acquired', 'renewed', 'expired', 'reclaimed', 'fenced', 'released']),
    workerId: z.string().max(128).nullable(),
    leaseGeneration: z.number().int().nonnegative().nullable(),
    recoveryCount: z.number().int().nonnegative().nullable(),
    detail: z.string().max(500).nullable(),
  })
  .strict()

export type LeaseObservabilityEntry = z.infer<typeof LeaseObservabilityEntrySchema>

export const ValidationCompletenessSchema = z.enum(['complete', 'partial', 'unknown'])
export type ValidationCompleteness = z.infer<typeof ValidationCompletenessSchema>

export const ValidationTelemetrySummarySchema = z
  .object({
    stages: z.array(z.string().max(128)).max(50),
    total: z.number().int().nonnegative().nullable(),
    passed: z.number().int().nonnegative().nullable(),
    failed: z.number().int().nonnegative().nullable(),
    skipped: z.number().int().nonnegative().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    environment: z.string().max(128).nullable(),
    completeness: ValidationCompletenessSchema,
    failureSummary: z.string().max(1000).nullable(),
  })
  .strict()

export type ValidationTelemetrySummary = z.infer<typeof ValidationTelemetrySummarySchema>

export const GitPublicationTelemetrySchema = z
  .object({
    branch: z.string().max(256).nullable(),
    patchApplied: z.boolean(),
    commitCreated: z.boolean(),
    pushedHeadSha: z.string().max(128).nullable(),
    remoteReconciled: z.boolean(),
    prNumber: z.number().int().positive().nullable(),
    prUrl: z.string().max(1024).nullable(),
    operations: z.array(z.string().max(256)).max(100),
    failures: z.array(z.string().max(500)).max(50),
  })
  .strict()

export type GitPublicationTelemetry = z.infer<typeof GitPublicationTelemetrySchema>

export const FailureClassificationSchema = z
  .object({
    category: FailureCategorySchema,
    confidence: z.enum(['high', 'medium', 'low']),
    uncertain: z.boolean(),
    summary: z.string().max(1000).nullable(),
    evidenceSources: z.array(z.string().max(128)).max(20),
  })
  .strict()

export type FailureClassification = z.infer<typeof FailureClassificationSchema>

export const RunObservabilitySummarySchema = z
  .object({
    correlationId: z.string().max(128).nullable(),
    timeline: z.array(CanonicalTimelineEntrySchema).max(500),
    leaseEvents: z.array(LeaseObservabilityEntrySchema).max(200),
    validation: ValidationTelemetrySummarySchema,
    gitPublication: GitPublicationTelemetrySchema,
    failureClassification: FailureClassificationSchema.nullable(),
    modelRetries: z.number().int().nonnegative(),
    modelFailureClass: z.string().max(128).nullable(),
  })
  .strict()

export type RunObservabilitySummary = z.infer<typeof RunObservabilitySummarySchema>

const LEGACY_MAP: ReadonlyMap<
  string,
  { readonly canonicalType: CanonicalLifecycleEventType; readonly stage: ObservabilityStage }
> = new Map([
  ['incident.received', { canonicalType: 'incident.received', stage: 'intake' }],
  ['webhook.received', { canonicalType: 'incident.received', stage: 'intake' }],
  ['run.queued', { canonicalType: 'incident.received', stage: 'intake' }],
  ['repository.authorized', { canonicalType: 'repository.authorized', stage: 'authorization' }],
  ['repository.denied', { canonicalType: 'repository.denied', stage: 'authorization' }],
  ['run.started', { canonicalType: 'lease.acquired', stage: 'lease' }],
  ['lease.acquired', { canonicalType: 'lease.acquired', stage: 'lease' }],
  ['lease.renewed', { canonicalType: 'lease.renewed', stage: 'lease' }],
  ['lease.expired', { canonicalType: 'lease.expired', stage: 'lease' }],
  ['lease.released', { canonicalType: 'lease.released', stage: 'lease' }],
  ['lease.fenced', { canonicalType: 'lease.fenced', stage: 'lease' }],
  ['run.reclaimed', { canonicalType: 'recovery.reclaimed', stage: 'recovery' }],
  ['recovery.reclaimed', { canonicalType: 'recovery.reclaimed', stage: 'recovery' }],
  ['run.resumed', { canonicalType: 'recovery.resumed', stage: 'recovery' }],
  ['recovery.resumed', { canonicalType: 'recovery.resumed', stage: 'recovery' }],
  ['run.limited', { canonicalType: 'recovery.deferred', stage: 'recovery' }],
  ['run.sandbox_unavailable', { canonicalType: 'recovery.deferred', stage: 'recovery' }],
  ['run.retrieved', { canonicalType: 'baseline.reproduced', stage: 'reproduction' }],
  ['baseline.reproduced', { canonicalType: 'baseline.reproduced', stage: 'reproduction' }],
  ['run.not_reproduced', { canonicalType: 'baseline.not_reproduced', stage: 'reproduction' }],
  ['baseline.not_reproduced', { canonicalType: 'baseline.not_reproduced', stage: 'reproduction' }],
  ['run.unfixable_failure', { canonicalType: 'baseline.unfixable', stage: 'reproduction' }],
  ['run.diagnosing', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.diagnosed', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.planning', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.planned', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.plan_updated', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.investigated', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.patching', { canonicalType: 'candidate.generation_started', stage: 'generation' }],
  ['run.patched', { canonicalType: 'candidate.generated', stage: 'generation' }],
  ['candidate.generated', { canonicalType: 'candidate.generated', stage: 'generation' }],
  ['run.candidate_resumed', { canonicalType: 'recovery.resumed', stage: 'recovery' }],
  ['candidate.rejected', { canonicalType: 'candidate.rejected', stage: 'generation' }],
  ['run.sandboxing', { canonicalType: 'validation.started', stage: 'validation' }],
  ['validation.started', { canonicalType: 'validation.started', stage: 'validation' }],
  ['evidence.generated', { canonicalType: 'evidence.generated', stage: 'evidence' }],
  ['agent.run', { canonicalType: 'evidence.recorded', stage: 'evidence' }],
  ['agent.tool', { canonicalType: 'evidence.recorded', stage: 'evidence' }],
  ['run.publishing', { canonicalType: 'git.operation', stage: 'git' }],
  ['git.operation', { canonicalType: 'git.operation', stage: 'git' }],
  ['git.commit_created', { canonicalType: 'git.commit_created', stage: 'git' }],
  ['git.pushed', { canonicalType: 'git.pushed', stage: 'git' }],
  [
    'run.remote_branch_divergence_unexplained',
    { canonicalType: 'git.remote_diverged', stage: 'git' },
  ],
  ['git.remote_diverged', { canonicalType: 'git.remote_diverged', stage: 'git' }],
  ['run.pr_opened', { canonicalType: 'pr.opened', stage: 'publication' }],
  ['pr.opened', { canonicalType: 'pr.opened', stage: 'publication' }],
  ['run.head_sha_updated', { canonicalType: 'pr.updated', stage: 'publication' }],
  ['pr.updated', { canonicalType: 'pr.updated', stage: 'publication' }],
  ['pr.reconciled', { canonicalType: 'pr.reconciled', stage: 'publication' }],
  ['run.awaiting_review', { canonicalType: 'pr.awaiting_review', stage: 'publication' }],
  ['pr.awaiting_review', { canonicalType: 'pr.awaiting_review', stage: 'publication' }],
  ['run.awaiting_hitl', { canonicalType: 'pr.awaiting_review', stage: 'publication' }],
  ['run.hitl_approved', { canonicalType: 'pr.awaiting_review', stage: 'publication' }],
  ['run.hitl_feedback', { canonicalType: 'candidate.rejected', stage: 'generation' }],
  ['run.merged', { canonicalType: 'pr.merged', stage: 'publication' }],
  ['run.succeeded', { canonicalType: 'pr.merged', stage: 'publication' }],
  ['pull_request.merged', { canonicalType: 'pr.merged', stage: 'publication' }],
  ['pr.merged', { canonicalType: 'pr.merged', stage: 'publication' }],
  ['run.publish_failed', { canonicalType: 'pr.publication_failed', stage: 'publication' }],
  ['run.merge_failed', { canonicalType: 'pr.publication_failed', stage: 'publication' }],
  ['pr.publication_failed', { canonicalType: 'pr.publication_failed', stage: 'publication' }],
  ['run.stopped', { canonicalType: 'run.cancelled', stage: 'cancellation' }],
  ['run.aborted', { canonicalType: 'run.cancelled', stage: 'cancellation' }],
  ['run.hitl_aborted', { canonicalType: 'run.cancelled', stage: 'cancellation' }],
  ['run.cancelled', { canonicalType: 'run.cancelled', stage: 'cancellation' }],
  ['run.escalated', { canonicalType: 'run.escalated', stage: 'cancellation' }],
  ['run.no_failure', { canonicalType: 'baseline.not_reproduced', stage: 'reproduction' }],
  ['run.conflict_check_failed', { canonicalType: 'baseline.unfixable', stage: 'reproduction' }],
  ['run.conflict_resolved', { canonicalType: 'pr.reconciled', stage: 'publication' }],
  ['run.deploy_recovered', { canonicalType: 'pr.merged', stage: 'publication' }],
  ['run.deploy_failed', { canonicalType: 'run.failed', stage: 'failure' }],
  ['run.attempt_failed', { canonicalType: 'run.failed', stage: 'failure' }],
  ['run.gave_up', { canonicalType: 'run.failed', stage: 'failure' }],
  ['run.failed', { canonicalType: 'run.failed', stage: 'failure' }],
  ['heal.failed', { canonicalType: 'run.failed', stage: 'failure' }],
  ['agent.failed', { canonicalType: 'run.failed', stage: 'failure' }],
  ['worker.failed', { canonicalType: 'run.failed', stage: 'failure' }],
])

export function mapRawAuditEventToCanonical(
  rawType: string,
  payload?: Readonly<Record<string, unknown>>,
): {
  readonly canonicalType: CanonicalLifecycleEventType
  readonly stage: ObservabilityStage
  readonly uncertain: boolean
} {
  if (rawType === 'run.sandboxed') {
    const verdict = payload?.verdict
    if (verdict === 'pass')
      return { canonicalType: 'validation.passed', stage: 'validation', uncertain: false }
    if (verdict === 'fail')
      return { canonicalType: 'validation.failed', stage: 'validation', uncertain: false }
    if (verdict === 'timeout' || verdict === 'error') {
      return { canonicalType: 'validation.interrupted', stage: 'validation', uncertain: false }
    }
    return { canonicalType: 'evidence.recorded', stage: 'validation', uncertain: true }
  }

  const direct = LEGACY_MAP.get(rawType)
  if (direct) return { ...direct, uncertain: false }
  return { canonicalType: 'evidence.recorded', stage: 'evidence', uncertain: true }
}
