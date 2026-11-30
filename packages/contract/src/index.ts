import { z } from 'zod'
import { RunStatusSchema } from './run-status.ts'
import {
  HitlDecisionRecordSchema,
  PatchAttemptSummarySchema,
  RunCommandRecordSchema,
  RunEvidenceSummarySchema,
  RunTriageEvidenceSchema,
  RunUsageSummarySchema,
  RunWorkerLeaseSchema,
  RunWorkerStateSchema,
} from './run-supervision.ts'
import { RunObservabilitySummarySchema } from './observability.ts'

export * from './run-supervision.ts'
export * from './observability.ts'

const IdentifierSchema = z.string().min(1)
const TimestampSchema = z.string().datetime({ offset: true })
const JsonObjectSchema = z.record(z.string(), z.unknown())

export { RunStatusSchema, type RunStatus } from './run-status.ts'

export const RunKindSchema = z.enum(['ci', 'cd', 'security', 'conflict'])

export type RunKind = z.infer<typeof RunKindSchema>

export const SandboxVerdictSchema = z.enum(['pass', 'fail', 'timeout', 'error'])

export type SandboxVerdict = z.infer<typeof SandboxVerdictSchema>

const PrNumberSchema = z.number().int().positive()
const PrUrlSchema = z.url({ protocol: /^https$/ })

/**
 * Where a heal runs:
 * - `'worker'`  — the VPS Graphile Worker (default; existing behaviour).
 * - `'local'`   — the desktop Electron runner; the VPS stores the run but
 *                 does not enqueue a job. The local runner calls POST /runs/:id/publish
 *                 when it has a patch.
 */
export const HealExecutionTargetSchema = z.enum(['worker', 'local'])
export type HealExecutionTarget = z.infer<typeof HealExecutionTargetSchema>

/**
 * The PR fields, verdict and attempt count are absent until the run has rows
 * for them, and on a store that does not record them.
 */
export const RunSummarySchema = z
  .object({
    id: IdentifierSchema,
    repositoryId: IdentifierSchema,
    sourceSha: IdentifierSchema,
    targetBranch: IdentifierSchema,
    status: RunStatusSchema,
    kind: RunKindSchema.default('ci'),
    version: z.number().int().nonnegative(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    prNumber: PrNumberSchema.optional(),
    prUrl: PrUrlSchema.optional(),
    /** The newest sandbox run's verdict, the one the merge gate reads. */
    sandboxVerdict: SandboxVerdictSchema.optional(),
    /** Patch attempts recorded, including ones that never reached the sandbox. */
    attempts: z.number().int().nonnegative().optional(),
    /**
     * Where this heal runs. Absent on runs created before this field existed
     * (treated as 'worker' by callers). Present on newly created runs.
     */
    execution: HealExecutionTargetSchema.optional(),
    recoveryCount: z.number().int().nonnegative().optional(),
    workerState: RunWorkerStateSchema.optional(),
    hasUntestedCandidate: z.boolean().optional(),
    escalationReason: z.string().nullable().optional(),
    failureReason: z.string().nullable().optional(),
    cancellationReason: z.string().nullable().optional(),
  })
  .strict()

export type RunSummary = z.infer<typeof RunSummarySchema>

export const AuditEventSchema = z
  .object({
    id: IdentifierSchema,
    runId: IdentifierSchema.nullable(),
    eventType: IdentifierSchema,
    payload: JsonObjectSchema,
    actorUserId: IdentifierSchema.nullable(),
    createdAt: TimestampSchema,
  })
  .strict()

export type AuditEvent = z.infer<typeof AuditEventSchema>

export const SandboxResultSchema = z
  .object({
    attempt: z.number().int().nonnegative(),
    verdict: SandboxVerdictSchema,
    durationMs: z.number().int().nonnegative().nullable(),
    createdAt: TimestampSchema,
    candidateHash: z.string().max(128).nullable().optional(),
    baseSha: z.string().max(128).nullable().optional(),
    commands: z.array(RunCommandRecordSchema).optional(),
    exitCode: z.number().int().nullable().optional(),
    artifactRef: z.string().max(512).nullable().optional(),
  })
  .strict()

export type SandboxResult = z.infer<typeof SandboxResultSchema>

/** PR bodies are sections of a few thousand characters each; this bounds a bad row. */
export const PR_BODY_MAX_LENGTH = 20_000

export const PrPublicationSchema = z
  .object({
    number: PrNumberSchema,
    url: PrUrlSchema,
    /** Null on publications recorded before the pushed head was. */
    headSha: IdentifierSchema.nullable(),
    /** Redacted. Null on publications recorded before the body was. */
    body: z.string().max(PR_BODY_MAX_LENGTH).nullable(),
  })
  .strict()

export type PrPublication = z.infer<typeof PrPublicationSchema>

/** Past this the diff is cut and `truncated` is set; `files` still counts all of it. */
export const PATCH_DIFF_MAX_LENGTH = 200_000

// ---------------------------------------------------------------------------
// Local-run publication
// ---------------------------------------------------------------------------

/**
 * Maximum patch size for a locally-submitted diff. Matches PATCH_DIFF_MAX_LENGTH
 * so that the same constant bounds storage and the publish endpoint.
 */
export const PUBLISH_PATCH_MAX_BYTES = PATCH_DIFF_MAX_LENGTH

/**
 * What the local runner sends to POST /runs/:id/publish.
 * The server recomputes the candidateHash server-side from the patch bytes
 * to ensure integrity; the client's assertion is cross-checked, not trusted.
 */
export const PublishLocalRunRequestSchema = z
  .object({
    /** Unified diff produced by the local repair agent. */
    patch: z.string().min(1).max(PUBLISH_PATCH_MAX_BYTES),
    /**
     * SHA-256 hex digest of the patch bytes as the client computed it.
     * The server recalculates and rejects any mismatch.
     */
    candidateHash: z
      .string()
      .length(64)
      .regex(/^[0-9a-f]+$/i),
    /** Optional LLM-generated diagnosis forwarded for the audit trail (bounded). */
    diagnosis: z.string().max(12_000).optional(),
    /** Optional LLM-generated repair plan forwarded for the audit trail (bounded). */
    plan: z.string().max(12_000).optional(),
  })
  .strict()
export type PublishLocalRunRequest = z.infer<typeof PublishLocalRunRequestSchema>

/** A desktop heal may record that retrieve classified it as a deploy. Nothing else. */
export const SetLocalRunKindRequestSchema = z.object({ kind: z.literal('cd') }).strict()
export type SetLocalRunKindRequest = z.infer<typeof SetLocalRunKindRequestSchema>

// ---------------------------------------------------------------------------
// Audit event ingestion
// ---------------------------------------------------------------------------

/** Hard cap per ingestion request to bound memory and prevent log-flooding. */
export const INGEST_EVENTS_MAX = 50

/**
 * The only event types the local runner may record: heal progress the timeline shows.
 * An allowlist, not a blocklist, because the server reads some events to decide things
 * (`run.succeeded` marks a merge, `run.retrieved` and `run.deploy_*` steer deploy matching),
 * and a new server-authored event must not become forgeable by default. Run state changes
 * (queued, started, stopped, sandboxed, merged, …) are only ever written by the server.
 */
export const LOCAL_RUNNER_EVENT_TYPES: ReadonlySet<string> = new Set([
  'run.step',
  'run.tool_call',
  'run.diagnosing',
  'run.diagnosed',
  'run.investigated',
  'run.planning',
  'run.planned',
  'run.plan_updated',
  'run.agent_tried',
  'run.provider_limited',
  'run.provider_skipped',
  'run.provider_switched',
  'run.provider_unavailable',
  'run.patching',
  'run.patched',
  'run.no_failure',
  'run.not_reproduced',
  'run.unfixable_failure',
  'run.gave_up',
])

/** One event the local runner wants to sync to the server audit trail. */
export const IngestAuditEventSchema = z
  .object({
    eventType: z.string().min(1).max(100),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict()

export const IngestAuditEventsRequestSchema = z
  .object({
    events: z.array(IngestAuditEventSchema).max(INGEST_EVENTS_MAX),
  })
  .strict()
export type IngestAuditEventsRequest = z.infer<typeof IngestAuditEventsRequestSchema>

export const PatchFileSchema = z
  .object({
    path: z.string().min(1),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
  })
  .strict()

export type PatchFile = z.infer<typeof PatchFileSchema>

export const LatestPatchSchema = z
  .object({
    /** Redacted. */
    diff: z.string().max(PATCH_DIFF_MAX_LENGTH),
    truncated: z.boolean(),
    files: z.array(PatchFileSchema),
  })
  .strict()

export type LatestPatch = z.infer<typeof LatestPatchSchema>

export const RunDetailSchema = z
  .object({
    run: RunSummarySchema,
    auditEvents: z.array(AuditEventSchema),
    /** Oldest first. */
    sandboxResults: z.array(SandboxResultSchema),
    prPublication: PrPublicationSchema.nullable(),
    /** The newest patch attempt that passed the sandbox. */
    latestPatch: LatestPatchSchema.nullable(),
    worker: RunWorkerLeaseSchema.optional(),
    triage: RunTriageEvidenceSchema.nullable().optional(),
    patchAttempts: z.array(PatchAttemptSummarySchema).optional(),
    hitlDecisions: z.array(HitlDecisionRecordSchema).optional(),
    usage: RunUsageSummarySchema.optional(),
    evidenceSummary: RunEvidenceSummarySchema.optional(),
    observability: RunObservabilitySummarySchema.optional(),
  })
  .strict()

export const EscalateRunResponseSchema = z
  .object({
    run: RunSummarySchema,
    escalated: z.boolean(),
  })
  .strict()

export type EscalateRunResponse = z.infer<typeof EscalateRunResponseSchema>

export const RunListPageSchema = z
  .object({
    runs: z.array(RunSummarySchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  })
  .strict()

export type RunListPage = z.infer<typeof RunListPageSchema>

export type RunDetail = z.infer<typeof RunDetailSchema>

export const ActivityEventEnvelopeSchema = z
  .object({
    id: IdentifierSchema,
    type: IdentifierSchema,
    runId: IdentifierSchema.nullable(),
    occurredAt: TimestampSchema,
    payload: JsonObjectSchema,
  })
  .strict()

export type ActivityEventEnvelope = z.infer<typeof ActivityEventEnvelopeSchema>

/**
 * GitHub login: 1–39 letters, digits, or single hyphens. Dots and slashes are
 * paths, not owners, so they never reach a query.
 */
export const GithubOwnerSchema = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)

/**
 * GitHub repository name: 1–100 ASCII letters, digits, `.`, `-`, or `_`.
 * A leading dot is a path (`..`), and GitHub rejects a name that ends in `.git`.
 */
export const GithubRepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/)
  .refine((name) => !name.toLowerCase().endsWith('.git'))

/** One GitHub App URL segment. Lowercase, so it cannot be `.`, `..`, or `a/b`. */
export const GithubAppSlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(100)

const githubInstallUrl =
  /^https:\/\/github\.com\/apps\/[a-z0-9]+(?:-[a-z0-9]+)*\/installations\/new$/

export const GithubInstallUrlSchema = z
  .object({
    url: z.url().refine((value) => githubInstallUrl.test(value)),
  })
  .strict()

export type GithubInstallUrl = z.infer<typeof GithubInstallUrlSchema>

export const GithubInstallationStatusSchema = z
  .object({
    owner: GithubOwnerSchema,
    name: GithubRepoNameSchema,
    defaultBranch: z.string().min(1).max(1024),
  })
  .strict()

export type GithubInstallationStatus = z.infer<typeof GithubInstallationStatusSchema>

export const GithubRepositorySchema = z
  .object({
    id: IdentifierSchema,
    owner: GithubOwnerSchema,
    name: GithubRepoNameSchema,
    defaultBranch: z.string().min(1).max(1024),
  })
  .strict()

export type GithubRepository = z.infer<typeof GithubRepositorySchema>

export const GithubRepositoryListSchema = z
  .object({
    repositories: z.array(GithubRepositorySchema),
  })
  .strict()

export type GithubRepositoryList = z.infer<typeof GithubRepositoryListSchema>

/** The API and the CLI both say this. A 404 on the status route means "not installed yet". */
export const INSTALL_CONFIRMATION_NEEDS_DATABASE =
  'Install confirmation needs the hosted API with Postgres.'

const cliLoginId = z.string().min(1).max(200)

/**
 * RFC 8628's alphabet for codes a person compares by eye: no vowels, so no words,
 * and no digits, so nothing reads as another character.
 */
export const CLI_LOGIN_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

/**
 * The code Adamant shows. The browser asks for it and accepts the sign-in only
 * when the pasted code matches. A link sent to someone else accepts no code
 * their own Adamant is showing.
 */
export const CliLoginCodeSchema = z
  .string()
  .regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)

/** Browser path only. The poll secret stays in the POST body, never this URL. */
export const CliLoginStartSchema = z
  .object({
    loginId: cliLoginId,
    pollSecret: z.string().min(1).max(200),
    beginPath: z.string().regex(/^\/auth\/github\/cli\/begin\?login=[A-Za-z0-9_-]+$/),
    userCode: CliLoginCodeSchema,
  })
  .strict()

export type CliLoginStart = z.infer<typeof CliLoginStartSchema>

export const CliLoginPollSchema = z
  .object({
    loginId: cliLoginId,
    pollSecret: z.string().min(1).max(200),
  })
  .strict()

export const CliLoginPendingSchema = z
  .object({
    status: z.literal('pending'),
  })
  .strict()

export const CliLoginTokenSchema = z
  .object({
    token: z
      .string()
      .min(1)
      .refine((token) => !/[\s\p{Cc}]/u.test(token)),
  })
  .strict()

/**
 * The terminal's approval mode, kept on the user. `autoMerge: false` (manual) leaves a
 * heal's PR open for review on the repositories that user's GitHub account owns.
 */
export const UserSettingsSchema = z
  .object({
    autoMerge: z.boolean(),
  })
  .strict()

export type UserSettings = z.infer<typeof UserSettingsSchema>

// ---------------------------------------------------------------------------
// HITL (Human-in-the-Loop) decision contract
// ---------------------------------------------------------------------------

export const HitlActionSchema = z.enum(['approve', 'request_changes', 'abort'])
export type HitlAction = z.infer<typeof HitlActionSchema>

/** Maximum length of an optional reviewer reason. Long reasons are rejected early. */
export const HITL_REASON_MAX_LENGTH = 2000

export const HitlDecisionBodySchema = z
  .object({
    action: HitlActionSchema,
    /** Optional reviewer comment. Recorded in the append-only decision ledger. */
    reason: z.string().max(HITL_REASON_MAX_LENGTH).optional(),
  })
  .strict()

export type HitlDecisionBody = z.infer<typeof HitlDecisionBodySchema>

export const HitlDecisionResponseSchema = z
  .object({
    decisionId: z.string().uuid(),
    action: HitlActionSchema,
    runId: z.string().uuid(),
  })
  .strict()

export type HitlDecisionResponse = z.infer<typeof HitlDecisionResponseSchema>

export * from './conflicts.ts'
export * from './errors.ts'
export * from './heal-settings.ts'
export * from './providers.ts'
export * from './performance.ts'
export * from './workspace-sessions.ts'
export * from './code-security.ts'
