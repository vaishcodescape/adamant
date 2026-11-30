import { z } from 'zod'
import { RunStatusSchema } from './run-status.ts'

const IsoTimestampSchema = z.string().datetime({ offset: true })
const NonEmptyIdSchema = z.string().trim().min(1).max(128)
const ShaOrRefSchema = z.string().trim().min(1).max(256)

/** Lease and durability snapshot of a run's worker execution (`US-08` fields). */
export const RunWorkerStateSchema = z.enum(['active', 'expired', 'unclaimed'])
export type RunWorkerState = z.infer<typeof RunWorkerStateSchema>

export const RunWorkerLeaseSchema = z
  .object({
    state: RunWorkerStateSchema,
    leaseOwner: z.string().max(128).nullable(),
    leaseGeneration: z.number().int().nonnegative(),
    leasedUntil: IsoTimestampSchema.nullable(),
    heartbeatAt: IsoTimestampSchema.nullable(),
    recoveryCount: z.number().int().nonnegative(),
    hasUntestedCandidate: z.boolean(),
  })
  .strict()

export type RunWorkerLease = z.infer<typeof RunWorkerLeaseSchema>

/** Baseline failure triage persisted before patch generation. */
export const RunTriageEvidenceSchema = z
  .object({
    id: NonEmptyIdSchema,
    category: z.string().max(128).nullable(),
    reasonCode: z.string().max(128).nullable(),
    filePath: z.string().max(512).nullable(),
    lineNumber: z.number().int().positive().nullable(),
    parsedError: z.string().max(4000).nullable(),
    failingTests: z.array(z.string().max(512)).max(200),
    createdAt: IsoTimestampSchema,
  })
  .strict()

export type RunTriageEvidence = z.infer<typeof RunTriageEvidenceSchema>

export const PatchAttemptOutcomeSchema = z.enum(['pending', 'passed', 'failed', 'error'])
export type PatchAttemptOutcome = z.infer<typeof PatchAttemptOutcomeSchema>

/** One repair attempt recorded during execution, including failed attempts and reasons. */
export const PatchAttemptSummarySchema = z
  .object({
    id: NonEmptyIdSchema,
    attemptNumber: z.number().int().positive(),
    candidateHash: z.string().max(128),
    outcome: PatchAttemptOutcomeSchema,
    failureReason: z.string().max(2000).nullable(),
    startedAt: IsoTimestampSchema.nullable(),
    finishedAt: IsoTimestampSchema.nullable(),
    createdAt: IsoTimestampSchema,
  })
  .strict()

export type PatchAttemptSummary = z.infer<typeof PatchAttemptSummarySchema>

/** One immutable HITL decision recorded for the run. */
export const HitlDecisionRecordSchema = z
  .object({
    id: NonEmptyIdSchema,
    action: z.enum(['approve', 'request_changes', 'abort']),
    reason: z.string().max(2000).nullable(),
    decidedByUserId: NonEmptyIdSchema,
    decidedAt: IsoTimestampSchema,
    runVersion: z.number().int().nonnegative(),
    candidateHash: z.string().max(128).nullable(),
    baseSha: z.string().max(128).nullable(),
  })
  .strict()

export type HitlDecisionRecord = z.infer<typeof HitlDecisionRecordSchema>

export const ToolCallBreakdownSchema = z
  .object({
    toolName: z.string().max(128),
    count: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .strict()

export const RunToolUsageSchema = z
  .object({
    totalCalls: z.number().int().nonnegative(),
    failedCalls: z.number().int().nonnegative(),
    byTool: z.array(ToolCallBreakdownSchema),
  })
  .strict()

export const RunModelUsageSchema = z
  .object({
    provider: z.string().max(64),
    model: z.string().max(128).nullable(),
    transport: z.string().max(32).nullable(),
    requests: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    cachedTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative().nullable(),
  })
  .strict()

export const RunCostStatusSchema = z.enum(['unavailable', 'partial', 'estimated'])
export type RunCostStatus = z.infer<typeof RunCostStatusSchema>

export const RunCostSummarySchema = z
  .object({
    status: RunCostStatusSchema,
    currency: z.literal('USD').nullable(),
    amountUsd: z.number().nonnegative().nullable(),
    methodology: z.string().max(500),
  })
  .strict()

export const RunUsageSummarySchema = z
  .object({
    models: z.array(RunModelUsageSchema),
    totals: z
      .object({
        requests: z.number().int().nonnegative(),
        inputTokens: z.number().int().nonnegative(),
        cachedTokens: z.number().int().nonnegative(),
        outputTokens: z.number().int().nonnegative(),
        reasoningTokens: z.number().int().nonnegative(),
        durationMs: z.number().int().nonnegative(),
      })
      .strict(),
    tools: RunToolUsageSchema,
    cost: RunCostSummarySchema,
  })
  .strict()

export type RunUsageSummary = z.infer<typeof RunUsageSummarySchema>

export const RunEvidenceSummarySchema = z
  .object({
    testedChecks: z.array(z.string().max(256)),
    untestedNote: z.string().max(500).nullable(),
    uncertainItems: z.array(z.string().max(500)),
    limitations: z.array(z.string().max(500)),
    escalationReason: z.string().max(2000).nullable(),
    cancellationReason: z.string().max(2000).nullable(),
    failureReason: z.string().max(2000).nullable(),
  })
  .strict()

export type RunEvidenceSummary = z.infer<typeof RunEvidenceSummarySchema>

export const RUN_LIST_DEFAULT_LIMIT = 50
export const RUN_LIST_MAX_LIMIT = 100

/** Filter and pagination query parameters for `GET /runs`. */
export const RunListQuerySchema = z
  .object({
    status: z.array(RunStatusSchema).max(9).optional(),
    repositoryId: NonEmptyIdSchema.optional(),
    q: z.string().trim().min(1).max(100).optional(),
    from: IsoTimestampSchema.optional(),
    to: IsoTimestampSchema.optional(),
    limit: z.number().int().min(1).max(RUN_LIST_MAX_LIMIT).optional(),
    offset: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()

export type RunListQuery = z.infer<typeof RunListQuerySchema>

/** Optional request body for `POST /runs/:id/stop` and `POST /runs/:id/resume`. */
export const RunControlBodySchema = z
  .object({
    expectedVersion: z.number().int().nonnegative().optional(),
    reason: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()

export type RunControlBody = z.infer<typeof RunControlBodySchema>

/** Request body for `POST /runs/:id/escalate`. */
export const EscalateRunBodySchema = z
  .object({
    reason: z.string().trim().min(1, 'Escalation reason is required.').max(2000),
    expectedVersion: z.number().int().nonnegative().optional(),
  })
  .strict()

export type EscalateRunBody = z.infer<typeof EscalateRunBodySchema>

export const RunCommandRecordSchema = z.string().max(500)
export const CandidateShaSchema = ShaOrRefSchema
