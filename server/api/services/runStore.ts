import { databaseUrl } from '../../db/url.ts'
import { createSingleFlight } from './singleFlight.ts'
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm'
import { createHash, randomUUID } from 'node:crypto'
import {
  AuditEventSchema,
  PATCH_DIFF_MAX_LENGTH,
  LOCAL_RUNNER_EVENT_TYPES,
  PR_BODY_MAX_LENGTH,
  RunDetailSchema,
  RunSummarySchema,
  SandboxVerdictSchema,
  type EscalateRunBody,
  type HealExecutionTarget,
  type HealModelSettings,
  type AuditEvent,
  type HitlDecisionBody,
  type HitlDecisionRecord,
  type HitlDecisionResponse,
  type LatestPatch,
  type PatchAttemptSummary,
  type PrPublication,
  type RunControlBody,
  type RunDetail,
  type RunListPage,
  type RunListQuery,
  type RunSummary,
  type RunTriageEvidence,
  type RunWorkerLease,
  type SandboxResult,
  type SandboxVerdict,
} from '@adamant/contract'
import {
  approvals,
  auditEvents,
  createDb,
  githubInstallations,
  hitlDecisions,
  patchAttempts,
  prPublications,
  repositories,
  runs,
  repositoryHealSettings,
  sandboxResults,
  toolInvocations,
  triageResults,
  userIdentities,
  type Db,
} from '../../db/client.ts'
import { reopenFindingsForDeadRun } from '../../security/scan.ts'
import { summarizePatch } from '../../shared/diff.ts'
import { normalizeCorrelationId, withCorrelationPayload } from '../../shared/correlation.ts'
import { redactStructuredValue, redactText } from '../../shared/redact.ts'
import { auditEvent, type ActivityService } from './activityService.ts'
import { mayDecideHitl } from './hitl-access.ts'
import { enqueueGraphStep, enqueueHitlMerge } from './jobs.ts'
import { accessibleRepositories, visibleRun } from './repositoryAccess.ts'
import { resolveDurableGraphStepPayload, RunRepairMetadataError } from './run-job-payload.ts'
import { buildRunObservabilitySummary } from './run-observability.ts'
import {
  aggregateRunUsage,
  buildEvidenceSummary,
  deriveWorkerLease,
  extractRunReasons,
  filterAndPaginateRuns,
  normalizeRunListQuery,
} from './run-telemetry.ts'

export type CreateRunInput = {
  repositoryId: string
  sourceSha: string
  idempotencyKey: string
  userId: string
  modelSettings?: HealModelSettings
  /** Where the heal executes. Defaults to 'worker' (Graphile Worker on VPS). */
  execution?: HealExecutionTarget
  /** Optional caller trace/correlation identifier (`x-adamant-correlation-id`). */
  correlationId?: string
}

/** The repository id is not a known repository. The route answers 404, not 500. */
export class UnknownRepositoryError extends Error {
  constructor() {
    super('Repository not found')
    this.name = 'UnknownRepositoryError'
  }
}

/** The run does not exist or is not visible to this user. */
export class RunNotFoundError extends Error {
  constructor() {
    super('Run not found')
    this.name = 'RunNotFoundError'
  }
}

export { RunRepairMetadataError }

/**
 * Reasons a local-run publication is rejected (HTTP 400 / 409 depending on caller).
 * - `not_local_run`         — the run uses worker execution; only local runs may publish here.
 * - `hash_mismatch`         — the candidateHash the client sent does not match the server's digest.
 * - `already_published`     — a patch was already accepted for this run (409 idempotent replay).
 * - `run_not_active`        — the run has already finished or was aborted; publication is closed.
 * - `patch_too_large`       — the patch exceeds PATCH_DIFF_MAX_LENGTH bytes.
 */
export type PublishLocalRunErrorReason =
  'not_local_run' | 'hash_mismatch' | 'already_published' | 'run_not_active' | 'patch_too_large'

export class PublishLocalRunError extends Error {
  readonly reason: PublishLocalRunErrorReason
  constructor(reason: PublishLocalRunErrorReason, message: string) {
    super(message)
    this.name = 'PublishLocalRunError'
    this.reason = reason
  }
}

/**
 * The run exists but is not in `awaiting_hitl`. Returned when the run is in
 * `publishing` (merge in progress) or any other non-awaiting status.
 */
export class RunNotAwaitingHitlError extends Error {
  readonly currentStatus: string
  constructor(status: string) {
    super(`Run is not awaiting HITL: current status is ${status}`)
    this.name = 'RunNotAwaitingHitlError'
    this.currentStatus = status
  }
}

/** The run exists, but this user may not approve, request changes, or abort it. */
export class RunDecisionForbiddenError extends Error {
  constructor() {
    super(
      'Only the person who started this run, or the GitHub installation owner or installer, can decide it.',
    )
    this.name = 'RunDecisionForbiddenError'
  }
}

/** The run exists, is visible to the caller, and is in a state that cannot be escalated. */
export class RunNotEscalateableError extends Error {
  readonly currentStatus: string
  constructor(status: string) {
    super(`Run in status '${status}' cannot be escalated`)
    this.name = 'RunNotEscalateableError'
    this.currentStatus = status
  }
}

/** Optimistic concurrency mismatch: another maintainer or worker modified the run first. */
export class RunVersionConflictError extends Error {
  readonly expectedVersion: number
  readonly actualVersion: number
  constructor(expectedVersion: number, actualVersion: number) {
    super(`Run changed from version ${expectedVersion} to ${actualVersion}`)
    this.name = 'RunVersionConflictError'
    this.expectedVersion = expectedVersion
    this.actualVersion = actualVersion
  }
}

/**
 * Reasons an audit-event ingestion batch is rejected.
 * - `privileged_event`  — the batch has an event type outside LOCAL_RUNNER_EVENT_TYPES; only
 *                         the server may record it.
 * - `not_local_run`     — the run executes on the worker, which records its own trail.
 */
export type IngestEventsErrorReason = 'privileged_event' | 'not_local_run'

export class IngestEventsError extends Error {
  readonly reason: IngestEventsErrorReason
  constructor(reason: IngestEventsErrorReason, message: string) {
    super(message)
    this.name = 'IngestEventsError'
    this.reason = reason
  }
}

/** Rejects the whole batch before anything is written if one event is not the runner's to record. */
function assertLocalRunnerEvents(events: readonly IngestEventInput[]): void {
  for (const event of events) {
    if (!LOCAL_RUNNER_EVENT_TYPES.has(event.eventType)) {
      throw new IngestEventsError(
        'privileged_event',
        `Event type '${event.eventType}' may not be recorded by the local runner`,
      )
    }
  }
}

function assertLocalRun(execution: string | undefined): void {
  if (execution !== 'local') {
    throw new IngestEventsError(
      'not_local_run',
      'Only runs with execution=local accept events from the local runner',
    )
  }
}

export type PublishLocalRunInput = {
  patch: string
  candidateHash: string
  diagnosis?: string
  plan?: string
}

export type IngestEventInput = {
  eventType: string
  payload: Record<string, unknown>
}

/** Newest first. The CLI pages nothing yet, so the list is bounded here. */
export const RUN_LIST_LIMIT = 100

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FOREIGN_KEY_VIOLATION = '23503'

function isForeignKeyViolation(error: unknown): boolean {
  const cause = error instanceof Error && 'cause' in error ? error.cause : error
  return (cause as { code?: unknown } | null)?.code === FOREIGN_KEY_VIOLATION
}

export interface RunApiStore {
  create(input: CreateRunInput): Promise<{ run: RunSummary; created: boolean }>
  list(userId: string, query?: RunListQuery): Promise<readonly RunSummary[]>
  listPage?(userId: string, query?: RunListQuery): Promise<RunListPage>
  detail(userId: string, runId: string): Promise<RunDetail | null>
  /**
   * Stops a heal that has not finished: a queued one never starts, and a running one publishes
   * nothing more (the worker checks before every push, PR and merge). Null for a run the user
   * cannot see; `stopped: false` with the run as it is when it had already finished.
   */
  stop(
    userId: string,
    runId: string,
    options?: RunControlBody,
  ): Promise<{ run: RunSummary; stopped: boolean } | null>
  /**
   * Escalates an active or waiting run to `awaiting_hitl` with a maintainer reason,
   * fencing off active worker execution so a human decides the next action.
   */
  escalate?(
    userId: string,
    runId: string,
    body: EscalateRunBody,
  ): Promise<{ run: RunSummary; escalated: boolean }>
  /**
   * Records a human HITL decision (approve / request_changes / abort) for a run
   * that is currently in `awaiting_hitl`.
   */
  hitlDecision(
    userId: string,
    runId: string,
    body: HitlDecisionBody,
    options?: { expectedVersion?: number },
  ): Promise<HitlDecisionResponse>
  /**
   * Puts a stopped or failed heal back in the queue as the same run, so its earlier attempts stay
   * on record and the worker carries on from them. Null for a run the user cannot see;
   * `resumed: false` with the run as it is when it is not stopped or failed.
   */
  resume(
    userId: string,
    runId: string,
    options?: RunControlBody,
  ): Promise<{ run: RunSummary; resumed: boolean } | null>
  /**
   * Records that a local heal's retrieve classified the failure as a deploy.
   * Only `ci` becomes `cd`, and only for a local run this user started.
   * Optional so test doubles that never classify a run can omit it.
   */
  setLocalRunKind?(userId: string, runId: string): Promise<RunSummary | null>
  /**
   * Accepts a patch produced by the local desktop runner for a local-execution run.
   * Throws `PublishLocalRunError` for any validation failure (hash mismatch, wrong run type, etc.).
   * Null when the run does not exist or the caller cannot see it.
   */
  publishLocal(
    userId: string,
    runId: string,
    input: PublishLocalRunInput,
  ): Promise<{ run: RunSummary } | null>
  /**
   * Ingests audit events from the local runner into the server's audit trail.
   * Throws `IngestEventsError` if any event type is privileged (only the worker may record those).
   * Null when the run does not exist or the caller cannot see it.
   */
  ingestEvents(
    userId: string,
    runId: string,
    events: IngestEventInput[],
  ): Promise<{ ingested: number } | null>
}

/** The states a resume applies to: the heal ended without a result and can be picked up again. */
const RESUMABLE = ['aborted', 'failed'] as const
/** The states a maintainer escalation applies to: active or awaiting changes before HITL. */
const ESCALATABLE = ['queued', 'running', 'changes_requested'] as const
/** A local run accepts its patch only while it is still being healed. */
const LOCAL_PUBLISHABLE = ['queued', 'running'] as const

/** The states a stop applies to. A run waiting on its PR is settled on GitHub instead. */
const STOPPABLE = ['queued', 'running'] as const

/** What a summary adds to the run itself, from the rows the worker writes. */
type RunProgress = {
  pr?: { number: number; url: string } | undefined
  sandboxVerdict?: string | undefined
  attempts?: number | undefined
  escalationReason?: string | null | undefined
  failureReason?: string | null | undefined
  cancellationReason?: string | null | undefined
}

// Absent rather than null or zero, so a run with nothing recorded yet reads the
// same as it did before these fields existed.
function progressFields(progress: RunProgress) {
  return {
    ...(progress.pr ? { prNumber: progress.pr.number, prUrl: progress.pr.url } : {}),
    ...(progress.sandboxVerdict ? { sandboxVerdict: progress.sandboxVerdict } : {}),
    ...(progress.attempts ? { attempts: progress.attempts } : {}),
    ...(progress.escalationReason !== undefined
      ? { escalationReason: progress.escalationReason }
      : {}),
    ...(progress.failureReason !== undefined ? { failureReason: progress.failureReason } : {}),
    ...(progress.cancellationReason !== undefined
      ? { cancellationReason: progress.cancellationReason }
      : {}),
  }
}

function toRunSummary(run: typeof runs.$inferSelect, progress: RunProgress = {}): RunSummary {
  const lease = deriveWorkerLease({
    status: run.status as RunSummary['status'],
    leaseOwner: run.leaseOwner,
    leaseGeneration: run.leaseGeneration,
    leasedUntil: run.leasedUntil,
    heartbeatAt: run.heartbeatAt,
    recoveryCount: run.recoveryCount,
    untestedCandidate: run.untestedCandidate,
  })
  return RunSummarySchema.parse({
    id: run.id,
    repositoryId: run.repositoryId,
    sourceSha: run.sourceSha,
    targetBranch: run.targetBranch,
    status: run.status,
    kind: run.kind,
    version: run.version,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
    ...(run.execution ? { execution: run.execution as HealExecutionTarget } : {}),
    ...(lease.recoveryCount > 0 ? { recoveryCount: lease.recoveryCount } : {}),
    ...(lease.state !== 'unclaimed' ? { workerState: lease.state } : {}),
    ...(lease.hasUntestedCandidate ? { hasUntestedCandidate: true } : {}),
    ...progressFields(progress),
  })
}

type StoredPublication = {
  number: number
  url: string
  headSha: string | null
  body: string | null
}

// buildPrBody redacts the model's sections only; paths, test names and commands
// go in as the log had them. Reading it back is one more place a secret must not pass.
function toPrPublication(publication: StoredPublication): PrPublication {
  return {
    number: publication.number,
    url: publication.url,
    headSha: publication.headSha,
    body:
      publication.body === null ? null : redactText(publication.body).slice(0, PR_BODY_MAX_LENGTH),
  }
}

/**
 * Redacted before it is cut, so a secret across the cut is masked whole, and
 * cut at a line end so the inspector never shows half a line. `files` counts
 * the whole diff.
 */
function toLatestPatch(diff: string): LatestPatch {
  const redacted = redactText(diff)
  const truncated = redacted.length > PATCH_DIFF_MAX_LENGTH
  const lineEnd = redacted.lastIndexOf('\n', PATCH_DIFF_MAX_LENGTH - 1)
  return {
    diff: truncated
      ? redacted.slice(0, lineEnd >= 0 ? lineEnd + 1 : PATCH_DIFF_MAX_LENGTH)
      : redacted,
    truncated,
    files: summarizePatch(redacted)
      .filter((file) => file.path.length > 0)
      .map((file) => ({ path: file.path, additions: file.added, deletions: file.removed })),
  }
}

function toSandboxCommands(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((cmd) => redactText(cmd).slice(0, 500))
}

function toSandboxResult(row: {
  attemptNumber: number
  verdict: string
  candidateHash?: string | null
  baseSha?: string | null
  commands?: unknown
  exitCode?: number | null
  artifactRef?: string | null
  startedAt: Date
  finishedAt: Date | null
  createdAt: Date
}): SandboxResult {
  const commands = toSandboxCommands(row.commands)
  return {
    attempt: row.attemptNumber,
    verdict: SandboxVerdictSchema.parse(row.verdict),
    // The worker counts started_at back from the finish by the containers' run time.
    durationMs: row.finishedAt
      ? Math.max(0, row.finishedAt.getTime() - row.startedAt.getTime())
      : null,
    // A retried attempt rewrites its row; created_at is still the first try's.
    createdAt: (row.finishedAt ?? row.createdAt).toISOString(),
    ...(row.candidateHash !== undefined ? { candidateHash: row.candidateHash } : {}),
    ...(row.baseSha !== undefined ? { baseSha: row.baseSha } : {}),
    ...(commands.length > 0 ? { commands } : {}),
    ...(row.exitCode !== undefined ? { exitCode: row.exitCode } : {}),
    ...(row.artifactRef !== undefined
      ? { artifactRef: row.artifactRef ? redactText(row.artifactRef).slice(0, 512) : null }
      : {}),
  }
}

function toPatchAttemptOutcome(outcome: string): PatchAttemptSummary['outcome'] {
  if (outcome === 'success') return 'passed'
  if (outcome === 'failed_validation') return 'failed'
  if (outcome === 'generation_error') return 'error'
  return 'pending'
}

function toPatchAttemptSummary(row: typeof patchAttempts.$inferSelect): PatchAttemptSummary {
  return {
    id: row.id,
    attemptNumber: row.attemptNumber,
    candidateHash: row.candidateHash,
    outcome: toPatchAttemptOutcome(row.outcome),
    failureReason: row.failureReason ? redactText(row.failureReason).slice(0, 2000) : null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    createdAt: (row.finishedAt ?? row.startedAt).toISOString(),
  }
}

function toTriageEvidence(row: typeof triageResults.$inferSelect): RunTriageEvidence {
  const failingTests = Array.isArray(row.failingTests)
    ? row.failingTests
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, 200)
        .map((item) => redactText(item).slice(0, 512))
    : []
  return {
    id: row.id,
    category: row.category,
    reasonCode: row.reasonCode,
    filePath: row.filePath ? redactText(row.filePath).slice(0, 512) : null,
    lineNumber: row.lineNumber ?? null,
    parsedError: row.parsedError ? redactText(row.parsedError).slice(0, 4000) : null,
    failingTests,
    createdAt: row.createdAt.toISOString(),
  }
}

function toHitlDecisionRecord(row: typeof hitlDecisions.$inferSelect): HitlDecisionRecord {
  const action =
    row.action === 'approve' || row.action === 'request_changes' || row.action === 'abort'
      ? row.action
      : 'request_changes'
  return {
    id: row.id,
    action,
    reason: row.reason ? redactText(row.reason).slice(0, 2000) : null,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt.toISOString(),
    runVersion: row.runVersion,
    candidateHash: row.candidateHash,
    baseSha: row.baseSha || null,
  }
}

function toAuditEvent(event: typeof auditEvents.$inferSelect): AuditEvent {
  return AuditEventSchema.parse({
    id: event.id,
    runId: event.runId,
    eventType: event.eventType,
    payload: redactStructuredValue(event.payload),
    actorUserId: event.actorUserId,
    createdAt: event.createdAt.toISOString(),
  })
}

export function createPostgresRunApiStore(db: Db): RunApiStore {
  const listOnce = createSingleFlight()

  async function readListPage(userId: string, rawQuery?: RunListQuery): Promise<RunListPage> {
    const query = normalizeRunListQuery(rawQuery)
    if (query.repositoryId && !UUID.test(query.repositoryId)) {
      return { runs: [], total: 0, limit: query.limit, offset: query.offset, hasMore: false }
    }

    const conditions = [visibleRun(db, userId)]
    if (query.status && query.status.length > 0) {
      conditions.push(inArray(runs.status, [...query.status]))
    }
    if (query.repositoryId) {
      conditions.push(eq(runs.repositoryId, query.repositoryId))
    }
    if (query.from) {
      const fromDate = new Date(query.from)
      if (!Number.isNaN(fromDate.getTime())) conditions.push(gte(runs.updatedAt, fromDate))
    }
    if (query.to) {
      const toDate = new Date(query.to)
      if (!Number.isNaN(toDate.getTime())) conditions.push(lte(runs.updatedAt, toDate))
    }
    if (query.q) {
      const pattern = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`
      const textMatch = or(
        sql`${runs.id}::text ilike ${pattern}`,
        ilike(runs.sourceSha, pattern),
        ilike(runs.targetBranch, pattern),
      )
      if (textMatch) conditions.push(textMatch)
    }

    const whereClause = and(...conditions)
    const [countRows, rows] = await Promise.all([
      db.select({ total: count() }).from(runs).where(whereClause),
      db
        .select()
        .from(runs)
        .where(whereClause)
        .orderBy(desc(runs.createdAt))
        .limit(query.limit)
        .offset(query.offset),
    ])

    const total = Number(countRows[0]?.total ?? 0)
    if (rows.length === 0) {
      return { runs: [], total, limit: query.limit, offset: query.offset, hasMore: false }
    }

    // One query per table for the whole page, never one per run.
    const ids = rows.map((run) => run.id)
    const [publications, verdicts, attempts, reasonEvents] = await Promise.all([
      db
        .select({
          runId: prPublications.runId,
          number: prPublications.githubPrNumber,
          url: prPublications.prUrl,
        })
        .from(prPublications)
        .where(inArray(prPublications.runId, ids)),
      // The newest sandbox run per run, ordered as the worker's merge gate reads it.
      db
        .selectDistinctOn([sandboxResults.runId], {
          runId: sandboxResults.runId,
          verdict: sandboxResults.verdict,
        })
        .from(sandboxResults)
        .where(inArray(sandboxResults.runId, ids))
        .orderBy(
          sandboxResults.runId,
          desc(sandboxResults.startedAt),
          desc(sandboxResults.attemptNumber),
        ),
      db
        .select({ runId: patchAttempts.runId, attempts: count() })
        .from(patchAttempts)
        .where(inArray(patchAttempts.runId, ids))
        .groupBy(patchAttempts.runId),
      db
        .select()
        .from(auditEvents)
        .where(
          and(
            inArray(auditEvents.runId, ids),
            inArray(auditEvents.eventType, [
              'run.escalated',
              'run.stopped',
              'run.hitl_aborted',
              'run.resumed',
              'run.failed',
              'heal.failed',
              'agent.failed',
              'worker.failed',
            ]),
          ),
        )
        .orderBy(auditEvents.createdAt),
    ])

    const eventsByRun = new Map<string, AuditEvent[]>()
    for (const row of reasonEvents) {
      if (!row.runId) continue
      const bucket = eventsByRun.get(row.runId) ?? []
      bucket.push(toAuditEvent(row))
      eventsByRun.set(row.runId, bucket)
    }

    const prs = new Map(publications.map((row) => [row.runId, row]))
    const verdictOf = new Map(verdicts.map((row) => [row.runId, row.verdict]))
    const attemptsOf = new Map(attempts.map((row) => [row.runId, row.attempts]))
    const summaries = rows.map((run) => {
      const reasons = extractRunReasons(eventsByRun.get(run.id) ?? [], [])
      return toRunSummary(run, {
        pr: prs.get(run.id),
        sandboxVerdict: verdictOf.get(run.id),
        attempts: attemptsOf.get(run.id),
        ...(reasons.escalationReason ? { escalationReason: reasons.escalationReason } : {}),
        ...(reasons.failureReason ? { failureReason: reasons.failureReason } : {}),
        ...(reasons.cancellationReason ? { cancellationReason: reasons.cancellationReason } : {}),
      })
    })
    return {
      runs: summaries,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + summaries.length < total,
    }
  }

  async function authorizeRunControl(
    tx: Pick<Db, 'select' | 'execute'>,
    userId: string,
    runId: string,
    expectedVersion?: number,
  ): Promise<typeof runs.$inferSelect | null> {
    await tx.execute(sql`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`)

    const runRows = await tx
      .select({
        run: runs,
        accountGithubId: githubInstallations.accountGithubId,
        installedByGithubId: githubInstallations.installedByGithubId,
      })
      .from(runs)
      .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
      .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
      .where(
        and(eq(runs.id, runId), inArray(runs.repositoryId, accessibleRepositories(db, userId))),
      )
      .limit(1)
    const row = runRows[0]
    if (!row) return null

    const identityRows = await tx
      .select({ providerUserId: userIdentities.providerUserId })
      .from(userIdentities)
      .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'github')))
    if (
      !mayDecideHitl({
        userId,
        createdByUserId: row.run.createdByUserId,
        accountGithubId: row.accountGithubId,
        installedByGithubId: row.installedByGithubId,
        githubUserIds: identityRows.map((identity) => identity.providerUserId),
      })
    ) {
      throw new RunDecisionForbiddenError()
    }

    if (expectedVersion !== undefined && row.run.version !== expectedVersion) {
      throw new RunVersionConflictError(expectedVersion, row.run.version)
    }
    return row.run
  }

  return {
    async create(input) {
      if (!UUID.test(input.repositoryId)) throw new UnknownRepositoryError()

      return db.transaction(async (tx) => {
        const permitted = await tx
          .select({ id: repositories.id })
          .from(repositories)
          .where(
            and(
              eq(repositories.id, input.repositoryId),
              inArray(repositories.id, accessibleRepositories(db, input.userId)),
            ),
          )
          .limit(1)
        if (permitted.length === 0) throw new UnknownRepositoryError()
        const runId = randomUUID()
        const execution: HealExecutionTarget = input.execution ?? 'worker'
        const inserted = await tx
          .insert(runs)
          .values({
            id: runId,
            repositoryId: input.repositoryId,
            createdByUserId: input.userId,
            sourceSha: input.sourceSha,
            targetBranch: `adamant/${runId}`,
            idempotencyKey: input.idempotencyKey,
            status: 'queued',
            kind: input.idempotencyKey.startsWith('conflict:') ? 'conflict' : 'ci',
            execution,
          })
          .onConflictDoNothing()
          .returning()
          .catch((error: unknown) => {
            if (isForeignKeyViolation(error)) throw new UnknownRepositoryError()
            throw error
          })

        const created = inserted[0]
        if (created) {
          const [policy] = await tx
            .select({ modelSettings: repositoryHealSettings.modelSettings })
            .from(repositoryHealSettings)
            .where(eq(repositoryHealSettings.repositoryId, input.repositoryId))
            .limit(1)
          const modelSettings = input.modelSettings ?? policy?.modelSettings
          const correlationId = normalizeCorrelationId(input.correlationId)
          // Local runs do not enqueue a Graphile Worker job: the desktop runner
          // picks up the run and calls POST /runs/:id/publish when it has a patch.
          if (execution === 'worker') {
            await enqueueGraphStep(
              tx,
              runId,
              modelSettings,
              undefined,
              undefined,
              undefined,
              undefined,
              correlationId ?? undefined,
            )
          }
          // The webhook path records the same event. Without it a run started
          // here never reached `adamant watch`, and `adamant run` showed an
          // empty trail until the worker wrote something.
          await tx.insert(auditEvents).values({
            runId,
            eventType: 'run.queued',
            payload: withCorrelationPayload(correlationId, {
              sourceSha: input.sourceSha,
              execution,
              ...(input.modelSettings ? { modelSettings: input.modelSettings } : {}),
            }),
            actorUserId: input.userId,
          })
          return { run: toRunSummary(created), created: true }
        }

        const existing = await tx
          .select()
          .from(runs)
          .where(
            and(
              eq(runs.repositoryId, input.repositoryId),
              eq(runs.idempotencyKey, input.idempotencyKey),
              visibleRun(db, input.userId),
            ),
          )
          .limit(1)
        const run = existing[0]
        if (!run) throw new UnknownRepositoryError()
        return { run: toRunSummary(run), created: false }
      })
    },

    // Every window asks on each activity burst; identical reads in flight share one set of queries.
    list: async (userId, query) => {
      // The unpaginated list (desktop heal directory, CLI) has always returned up to RUN_LIST_LIMIT.
      const page = await listOnce(JSON.stringify([userId, query ?? null]), () =>
        readListPage(userId, query ?? { limit: RUN_LIST_LIMIT }),
      )
      return page.runs
    },

    listPage: (userId, query) =>
      listOnce(JSON.stringify([userId, query ?? null]), () => readListPage(userId, query)),

    async stop(userId, runId, options) {
      if (!UUID.test(runId)) return null
      return db.transaction(async (tx) => {
        const current = await authorizeRunControl(tx, userId, runId, options?.expectedVersion)
        if (!current) return null
        if (!STOPPABLE.some((status) => status === current.status)) {
          return { run: toRunSummary(current), stopped: false }
        }
        const stopped = await tx
          .update(runs)
          .set({
            status: 'aborted',
            updatedAt: new Date(),
            version: sql`${runs.version} + 1`,
            leaseOwner: null,
            leaseToken: null,
            leasedUntil: null,
            heartbeatAt: null,
          })
          .where(and(eq(runs.id, runId), inArray(runs.status, STOPPABLE)))
          .returning()
        const run = stopped[0]
        if (!run) {
          return { run: toRunSummary(current), stopped: false }
        }
        await tx.insert(auditEvents).values({
          runId,
          eventType: 'run.stopped',
          actorUserId: userId,
          payload: options?.reason
            ? { reason: redactText(options.reason).slice(0, 500), previousStatus: current.status }
            : { previousStatus: current.status },
        })
        await reopenFindingsForDeadRun(tx, runId)
        // A job no worker has claimed is removed. A claimed one sees the cleared lease & aborted
        // status via assertActiveLease and publishes nothing further.
        await tx.execute(sql`select graphile_worker.remove_job(${runId})`)
        return { run: toRunSummary(run), stopped: true }
      })
    },

    async escalate(userId, runId, body) {
      if (!UUID.test(runId)) throw new RunNotFoundError()
      return db.transaction(async (tx) => {
        const current = await authorizeRunControl(tx, userId, runId, body.expectedVersion)
        if (!current) throw new RunNotFoundError()
        if (current.status === 'awaiting_hitl') {
          return { run: toRunSummary(current), escalated: false }
        }
        if (!ESCALATABLE.some((status) => status === current.status)) {
          throw new RunNotEscalateableError(current.status)
        }
        const escalatedRows = await tx
          .update(runs)
          .set({
            status: 'awaiting_hitl',
            updatedAt: new Date(),
            version: sql`${runs.version} + 1`,
            leaseOwner: null,
            leaseToken: null,
            leasedUntil: null,
            heartbeatAt: null,
          })
          .where(and(eq(runs.id, runId), inArray(runs.status, ESCALATABLE)))
          .returning()
        const run = escalatedRows[0]
        if (!run) {
          throw new RunNotEscalateableError(current.status)
        }
        const reason = redactText(body.reason).slice(0, 1000)
        await tx.insert(auditEvents).values({
          runId,
          eventType: 'run.escalated',
          actorUserId: userId,
          payload: {
            reason,
            previousStatus: current.status,
            runVersion: current.version,
          },
        })
        await tx.execute(sql`select graphile_worker.remove_job(${runId})`)
        return {
          run: toRunSummary(run, { escalationReason: reason }),
          escalated: true,
        }
      })
    },

    async resume(userId, runId, options) {
      if (!UUID.test(runId)) return null
      return db.transaction(async (tx) => {
        const current = await authorizeRunControl(tx, userId, runId, options?.expectedVersion)
        if (!current) return null
        if (!RESUMABLE.some((status) => status === current.status)) {
          return { run: toRunSummary(current), resumed: false }
        }
        const jobPayload = await resolveDurableGraphStepPayload(tx, current)
        const resumed = await tx
          .update(runs)
          .set({
            status: 'queued',
            updatedAt: new Date(),
            version: sql`${runs.version} + 1`,
            leaseOwner: null,
            leaseToken: null,
            leasedUntil: null,
            heartbeatAt: null,
          })
          .where(and(eq(runs.id, runId), inArray(runs.status, RESUMABLE)))
          .returning()
        const run = resumed[0]
        if (!run) {
          return { run: toRunSummary(current), resumed: false }
        }
        // A local run belongs to the desktop runner; handing it to the worker would have
        // both of them heal it. The runner picks a queued local run up again on its own.
        if (run.execution === 'worker') {
          await enqueueGraphStep(
            tx,
            runId,
            jobPayload.modelSettings,
            jobPayload.conflictRepair,
            jobPayload.vulnerabilityRepair,
            jobPayload.upgradeDiff,
            jobPayload.codeVulnerabilityRepair,
          )
        }
        await tx.insert(auditEvents).values({
          runId,
          eventType: 'run.resumed',
          actorUserId: userId,
          payload: options?.reason
            ? { reason: redactText(options.reason).slice(0, 500), previousStatus: current.status }
            : { previousStatus: current.status },
        })
        return { run: toRunSummary(run), resumed: true }
      })
    },

    async detail(userId, runId) {
      // Not a uuid cannot name a run; asking Postgres would be a 500.
      if (!UUID.test(runId)) return null

      const rows = await db
        .select()
        .from(runs)
        .where(and(eq(runs.id, runId), visibleRun(db, userId)))
        .limit(1)
      const run = rows[0]
      if (!run) return null

      // Independent reads, once the run is known to be visible.
      const [events, sandboxRows, publications, patches, triageRows, decisionRows, toolRows] =
        await Promise.all([
          db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.runId, runId))
            .orderBy(auditEvents.createdAt),
          db
            .select({
              attemptNumber: sandboxResults.attemptNumber,
              verdict: sandboxResults.verdict,
              candidateHash: sandboxResults.candidateHash,
              baseSha: sandboxResults.baseSha,
              commands: sandboxResults.commands,
              exitCode: sandboxResults.exitCode,
              artifactRef: sandboxResults.artifactRef,
              startedAt: sandboxResults.startedAt,
              finishedAt: sandboxResults.finishedAt,
              createdAt: sandboxResults.createdAt,
            })
            .from(sandboxResults)
            .where(eq(sandboxResults.runId, runId))
            .orderBy(sandboxResults.startedAt, sandboxResults.attemptNumber),
          db
            .select({
              number: prPublications.githubPrNumber,
              url: prPublications.prUrl,
              headSha: prPublications.headSha,
              body: prPublications.body,
            })
            .from(prPublications)
            .where(eq(prPublications.runId, runId))
            .limit(1),
          // Every attempt metadata is read; passing diff is read only for successful attempts.
          db
            .select({
              id: patchAttempts.id,
              runId: patchAttempts.runId,
              attemptNumber: patchAttempts.attemptNumber,
              candidateHash: patchAttempts.candidateHash,
              outcome: patchAttempts.outcome,
              failureReason: patchAttempts.failureReason,
              patchDiff: sql<
                string | null
              >`case when ${patchAttempts.outcome} = 'success' then ${patchAttempts.patchDiff} end`,
              startedAt: patchAttempts.startedAt,
              finishedAt: patchAttempts.finishedAt,
            })
            .from(patchAttempts)
            .where(eq(patchAttempts.runId, runId))
            .orderBy(asc(patchAttempts.attemptNumber)),
          db.select().from(triageResults).where(eq(triageResults.runId, runId)).limit(1),
          db
            .select()
            .from(hitlDecisions)
            .where(eq(hitlDecisions.runId, runId))
            .orderBy(hitlDecisions.decidedAt),
          db
            .select({
              toolName: toolInvocations.toolName,
              outcome: toolInvocations.outcome,
            })
            .from(toolInvocations)
            .where(eq(toolInvocations.runId, runId)),
        ])

      const publication = publications[0]
      const passed = patches.findLast((patch) => patch.outcome === 'success')
      const mappedEvents = events.map(toAuditEvent)
      const mappedSandbox = sandboxRows.map(toSandboxResult)
      const mappedPatches = patches.map(toPatchAttemptSummary)
      const mappedTriage = triageRows[0] ? toTriageEvidence(triageRows[0]) : null
      const mappedDecisions = decisionRows.map(toHitlDecisionRecord)
      const latestPatch = passed ? toLatestPatch(passed.patchDiff ?? '') : null
      const worker = deriveWorkerLease({
        status: run.status as RunSummary['status'],
        leaseOwner: run.leaseOwner,
        leaseGeneration: run.leaseGeneration,
        leasedUntil: run.leasedUntil,
        heartbeatAt: run.heartbeatAt,
        recoveryCount: run.recoveryCount,
        untestedCandidate: run.untestedCandidate,
      })
      const usage = aggregateRunUsage(mappedEvents, toolRows)
      const baseSummary = toRunSummary(run, {
        pr: publication,
        sandboxVerdict: sandboxRows.at(-1)?.verdict,
        attempts: patches.length,
      })
      const evidenceSummary = buildEvidenceSummary({
        run: baseSummary,
        triage: mappedTriage,
        sandboxResults: mappedSandbox,
        patchAttempts: mappedPatches,
        hitlDecisions: mappedDecisions,
        auditEvents: mappedEvents,
        latestPatch,
        worker,
      })
      const observability = buildRunObservabilitySummary({
        run: {
          ...baseSummary,
          workerId: worker.leaseOwner,
        },
        auditEvents: mappedEvents,
        sandboxResults: mappedSandbox,
        prPublication: publication ?? null,
        patchAttempts: mappedPatches,
        toolInvocations: toolRows,
      })

      return RunDetailSchema.parse({
        run: toRunSummary(run, {
          pr: publication,
          sandboxVerdict: sandboxRows.at(-1)?.verdict,
          attempts: patches.length,
          ...(evidenceSummary.escalationReason
            ? { escalationReason: evidenceSummary.escalationReason }
            : {}),
          ...(evidenceSummary.failureReason
            ? { failureReason: evidenceSummary.failureReason }
            : {}),
          ...(evidenceSummary.cancellationReason
            ? { cancellationReason: evidenceSummary.cancellationReason }
            : {}),
        }),
        auditEvents: mappedEvents,
        sandboxResults: mappedSandbox,
        prPublication: publication ? toPrPublication(publication) : null,
        latestPatch,
        worker,
        triage: mappedTriage,
        patchAttempts: mappedPatches,
        hitlDecisions: mappedDecisions,
        usage,
        evidenceSummary,
        observability,
      })
    },

    async hitlDecision(userId, runId, body, options) {
      if (!UUID.test(runId)) throw new RunNotFoundError()

      return db.transaction(async (tx) => {
        // Serialize concurrent decisions (approve, request_changes, abort) and
        // the hitl_merge worker's claimForMerge by locking the run row first.
        // Both sides use FOR UPDATE so they queue behind each other, preventing
        // request_changes from invalidating an approval that claimForMerge is
        // reading in a parallel transaction.
        await tx.execute(sql`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`)

        const runRows = await tx
          .select({
            id: runs.id,
            status: runs.status,
            version: runs.version,
            createdByUserId: runs.createdByUserId,
            accountGithubId: githubInstallations.accountGithubId,
            installedByGithubId: githubInstallations.installedByGithubId,
          })
          .from(runs)
          .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
          .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
          .where(
            and(eq(runs.id, runId), inArray(runs.repositoryId, accessibleRepositories(db, userId))),
          )
          .limit(1)
        const run = runRows[0]
        if (!run) throw new RunNotFoundError()

        const identityRows = await tx
          .select({ providerUserId: userIdentities.providerUserId })
          .from(userIdentities)
          .where(and(eq(userIdentities.userId, userId), eq(userIdentities.provider, 'github')))
        if (
          !mayDecideHitl({
            userId,
            createdByUserId: run.createdByUserId,
            accountGithubId: run.accountGithubId,
            installedByGithubId: run.installedByGithubId,
            githubUserIds: identityRows.map((row) => row.providerUserId),
          })
        ) {
          throw new RunDecisionForbiddenError()
        }

        // 2. Check optimistic version before acting so stale UI actions do not apply silently.
        if (options?.expectedVersion !== undefined && run.version !== options.expectedVersion) {
          throw new RunVersionConflictError(options.expectedVersion, run.version)
        }

        // 3. The run must be in awaiting_hitl. publishing means a merge is already
        //    in progress (the hitl_merge worker claimed it) — answer 409.
        if (run.status !== 'awaiting_hitl') throw new RunNotAwaitingHitlError(run.status)

        // 3. Load pr_publications so we have candidateHash and baseSha for
        //    the decision ledger and the approvals upsert.
        const pubRows = await tx
          .select({
            candidateHash: prPublications.candidateHash,
            baseSha: prPublications.baseSha,
          })
          .from(prPublications)
          .where(eq(prPublications.runId, runId))
          .limit(1)
        const pub = pubRows[0]

        // 4. Write the immutable decision record first. The approvals table and
        //    any job reference this id via FK, so it must exist before them.
        const decisionId = randomUUID()
        await tx.insert(hitlDecisions).values({
          id: decisionId,
          runId,
          runVersion: run.version,
          // candidateHash is nullable in the ledger; populate when available.
          candidateHash: pub?.candidateHash ?? null,
          // baseSha is NOT NULL in the schema; use empty string as sentinel when
          // no publication exists yet (abort before PR creation is valid).
          baseSha: pub?.baseSha ?? '',
          decidedByUserId: userId,
          action: body.action,
          reason: body.reason ?? null,
        })

        if (body.action === 'approve') {
          // Cannot approve without a published PR — there is nothing to merge.
          if (!pub) throw new RunNotAwaitingHitlError('no_pr_publication')

          // Upsert the approvals snapshot. ON CONFLICT updates the existing row
          // so a re-approval after request_changes reactivates the same slot.
          await tx
            .insert(approvals)
            .values({
              runId,
              runVersion: run.version,
              candidateHash: pub.candidateHash,
              baseSha: pub.baseSha,
              decisionId,
              status: 'active',
            })
            .onConflictDoUpdate({
              target: approvals.runId,
              set: {
                runVersion: run.version,
                candidateHash: pub.candidateHash,
                baseSha: pub.baseSha,
                decisionId,
                status: 'active',
                invalidatedAt: null,
                invalidatedReason: null,
              },
            })

          // Enqueue the merge job in the same transaction so an approval row
          // never exists without a job queued to act on it.
          await enqueueHitlMerge(tx, runId)

          await tx.insert(auditEvents).values({
            runId,
            eventType: 'run.hitl_approved',
            actorUserId: userId,
            payload: { runVersion: run.version },
          })
        } else if (body.action === 'request_changes') {
          // Soft-invalidate any active approval. The run stays in awaiting_hitl;
          // agent revision after reviewer feedback is a separate future feature.
          await tx
            .update(approvals)
            .set({
              status: 'invalidated',
              invalidatedAt: new Date(),
              invalidatedReason: 'request_changes',
            })
            .where(and(eq(approvals.runId, runId), eq(approvals.status, 'active')))

          await tx.insert(auditEvents).values({
            runId,
            eventType: 'run.hitl_feedback',
            actorUserId: userId,
            payload: {
              // Redact before persisting; reviewer comments can contain token text.
              reason: body.reason ? redactText(body.reason).slice(0, 500) : null,
            },
          })
        } else {
          // abort: invalidate any active approval and transition the run out of
          // awaiting_hitl atomically. The CAS (.where status = awaiting_hitl) is
          // already satisfied at the top of this transaction, but keeping it on
          // the update prevents a race with a concurrent publishing transition.
          await tx
            .update(approvals)
            .set({
              status: 'invalidated',
              invalidatedAt: new Date(),
              invalidatedReason: null,
            })
            .where(and(eq(approvals.runId, runId), eq(approvals.status, 'active')))

          await tx
            .update(runs)
            .set({ status: 'aborted', updatedAt: new Date(), version: sql`${runs.version} + 1` })
            .where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_hitl')))

          await tx.insert(auditEvents).values({
            runId,
            eventType: 'run.hitl_aborted',
            actorUserId: userId,
            payload: { reason: body.reason ? redactText(body.reason).slice(0, 500) : null },
          })
          await reopenFindingsForDeadRun(tx, runId)
        }

        return { decisionId, action: body.action, runId }
      })
    },

    async publishLocal(userId, runId, input) {
      if (!UUID.test(runId)) return null

      // Validate patch size (belt-and-suspenders; contract already limits it).
      if (input.patch.length > PATCH_DIFF_MAX_LENGTH) {
        throw new PublishLocalRunError('patch_too_large', 'Patch exceeds the maximum allowed size')
      }

      // Server-side hash verification: recalculate and compare.
      const serverHash = createHash('sha256').update(input.patch).digest('hex')
      if (serverHash !== input.candidateHash.toLowerCase()) {
        throw new PublishLocalRunError(
          'hash_mismatch',
          'candidateHash does not match the server-computed SHA-256 of the patch',
        )
      }

      return db.transaction(async (tx) => {
        // Locked so a concurrent stop, abort or second publish queues behind this one
        // instead of being overwritten by it.
        const rows = await tx
          .select()
          .from(runs)
          .where(and(eq(runs.id, runId), eq(runs.createdByUserId, userId), visibleRun(db, userId)))
          .limit(1)
          .for('update')
        const run = rows[0]
        if (!run) return null

        if (run.execution !== 'local') {
          throw new PublishLocalRunError(
            'not_local_run',
            'Only runs with execution=local may publish via this endpoint',
          )
        }

        // Checked before the status: a publish that succeeded has already moved the run to
        // awaiting_hitl, so a retry must hear already_published (409), not run_not_active.
        const existingPatches = await tx
          .select({ outcome: patchAttempts.outcome })
          .from(patchAttempts)
          .where(and(eq(patchAttempts.runId, runId), eq(patchAttempts.outcome, 'success')))
          .limit(1)
        if (existingPatches.length > 0) {
          throw new PublishLocalRunError(
            'already_published',
            'A passing patch has already been recorded for this run',
          )
        }

        if (!LOCAL_PUBLISHABLE.some((status) => status === run.status)) {
          throw new PublishLocalRunError(
            'run_not_active',
            `Run is in status '${run.status}' and no longer accepts publication`,
          )
        }

        // Record the patch attempt.
        const attemptNumber = 1
        await tx.insert(patchAttempts).values({
          runId,
          attemptNumber,
          candidateHash: serverHash,
          outcome: 'success',
          patchDiff: input.patch,
        })

        // Local runs always go to awaiting_hitl: a human must approve before anything
        // merges, since we cannot verify tests ran in an isolated sandbox.
        // Known gap (Milestone 2): nothing opens a PR from this patch yet, so there is no
        // pr_publications row and approve answers 409 no_pr_publication; abort still works.
        const updated = await tx
          .update(runs)
          .set({
            status: 'awaiting_hitl',
            updatedAt: new Date(),
            version: sql`${runs.version} + 1`,
          })
          .where(and(eq(runs.id, runId), inArray(runs.status, LOCAL_PUBLISHABLE)))
          .returning()
        const updatedRun = updated[0]
        if (!updatedRun) throw new Error(`publishLocal: run ${runId} vanished during status update`)

        // Audit the publication.
        await tx.insert(auditEvents).values({
          runId,
          eventType: 'run.local_patch_submitted',
          payload: {
            candidateHash: serverHash,
            ...(input.diagnosis ? { diagnosis: input.diagnosis } : {}),
            ...(input.plan ? { plan: input.plan } : {}),
          },
          actorUserId: userId,
        })

        return { run: toRunSummary(updatedRun) }
      })
    },

    async ingestEvents(userId, runId, events) {
      if (!UUID.test(runId)) return null

      assertLocalRunnerEvents(events)

      const rows = await db
        .select({ execution: runs.execution })
        .from(runs)
        .where(and(eq(runs.id, runId), eq(runs.createdByUserId, userId), visibleRun(db, userId)))
        .limit(1)
      const run = rows[0]
      if (!run) return null
      assertLocalRun(run.execution)

      if (events.length === 0) return { ingested: 0 }

      await db.insert(auditEvents).values(
        events.map((event) => ({
          runId,
          eventType: event.eventType,
          payload: event.payload,
          actorUserId: userId,
        })),
      )

      return { ingested: events.length }
    },

    async setLocalRunKind(userId, runId) {
      if (!UUID.test(runId)) return null
      const now = new Date()
      const updated = await db
        .update(runs)
        .set({ kind: 'cd', updatedAt: now, version: sql`${runs.version} + 1` })
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.createdByUserId, userId),
            visibleRun(db, userId),
            eq(runs.execution, 'local'),
            eq(runs.kind, 'ci'),
          ),
        )
        .returning()
      const changed = updated[0]
      if (changed) return toRunSummary(changed)
      const existing = await db
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.createdByUserId, userId),
            visibleRun(db, userId),
            eq(runs.execution, 'local'),
          ),
        )
        .limit(1)
      const row = existing[0]
      return row?.kind === 'cd' ? toRunSummary(row) : null
    },
  }
}

// The stand-in keeps the newest runs only; a dev server can stay up for days.
const MEMORY_RUN_LIMIT = 1_000

type PatchOutcome = 'success' | 'failed_validation' | 'generation_error'

/**
 * The rows the worker's recorder writes, for a store no worker writes to. Shaped
 * like the recorder's records so a test can pass the same object to both. An
 * unknown or evicted run id is ignored.
 */
export interface MemoryRunRecords {
  sandboxResult(
    runId: string,
    record: {
      attemptNumber: number
      verdict: SandboxVerdict
      durationMs?: number
      candidateHash?: string | null
      baseSha?: string | null
      commands?: string[]
      exitCode?: number | null
      artifactRef?: string | null
    },
  ): void
  patchAttempt(
    runId: string,
    record: {
      attemptNumber: number
      outcome: PatchOutcome
      patchDiff: string
      candidateHash?: string
      failureReason?: string | null
    },
  ): void
  prPublication(
    runId: string,
    record: { prNumber: number; prUrl: string; headSha?: string; body?: string },
  ): void
  triageResult?(
    runId: string,
    record: {
      category: string
      reasonCode: string
      filePath?: string | null
      lineNumber?: number | null
      parsedError?: string | null
      failingTests?: string[]
    },
  ): void
  toolInvocation?(runId: string, record: { toolName: string; outcome: string }): void
  workerLease?(
    runId: string,
    lease: Partial<{
      leaseOwner: string | null
      leaseGeneration: number
      leasedUntil: Date | string | null
      heartbeatAt: Date | string | null
      recoveryCount: number
      hasUntestedCandidate: boolean
    }>,
  ): void
  auditEvent?(
    runId: string,
    record: { eventType: string; payload: Record<string, unknown>; actorUserId?: string | null },
  ): void
}

export type MemoryRunApiStore = RunApiStore & MemoryRunRecords

type MemoryPatchRecord = {
  id: string
  attemptNumber: number
  candidateHash: string
  outcome: PatchOutcome
  failureReason: string | null
  patchDiff: string
  startedAt: string
  finishedAt: string | null
}

type MemoryWorkerMeta = {
  leaseOwner: string | null
  leaseGeneration: number
  leasedUntil: string | null
  heartbeatAt: string | null
  recoveryCount: number
  hasUntestedCandidate: boolean
}

type MemoryEntry = {
  run: RunSummary
  userId: string
  key: string
  events: AuditEvent[]
  // Newest last, as Postgres orders them; a rewritten attempt moves to the end.
  sandboxResults: SandboxResult[]
  patches: MemoryPatchRecord[]
  publication: StoredPublication | null
  triage: RunTriageEvidence | null
  toolInvocations: { toolName: string; outcome: string }[]
  hitlDecisions: HitlDecisionRecord[]
  workerMeta: MemoryWorkerMeta
}

function memoryWorkerLease(entry: MemoryEntry): RunWorkerLease {
  return deriveWorkerLease({
    status: entry.run.status,
    leaseOwner: entry.workerMeta.leaseOwner,
    leaseGeneration: entry.workerMeta.leaseGeneration,
    leasedUntil: entry.workerMeta.leasedUntil,
    heartbeatAt: entry.workerMeta.heartbeatAt,
    recoveryCount: entry.workerMeta.recoveryCount,
    untestedCandidate: entry.workerMeta.hasUntestedCandidate,
  })
}

function memorySummary(entry: MemoryEntry): RunSummary {
  const lease = memoryWorkerLease(entry)
  const reasons = extractRunReasons(
    entry.events,
    entry.patches.map((patch) => ({
      id: patch.id,
      attemptNumber: patch.attemptNumber,
      candidateHash: patch.candidateHash,
      outcome: toPatchAttemptOutcome(patch.outcome),
      failureReason: patch.failureReason,
      startedAt: patch.startedAt,
      finishedAt: patch.finishedAt,
      createdAt: patch.finishedAt ?? patch.startedAt,
    })),
  )
  return RunSummarySchema.parse({
    ...entry.run,
    ...(lease.recoveryCount > 0 ? { recoveryCount: lease.recoveryCount } : {}),
    ...(lease.state !== 'unclaimed' ? { workerState: lease.state } : {}),
    ...(lease.hasUntestedCandidate ? { hasUntestedCandidate: true } : {}),
    ...progressFields({
      pr: entry.publication ?? undefined,
      sandboxVerdict: entry.sandboxResults.at(-1)?.verdict,
      attempts: entry.patches.length,
      ...(reasons.escalationReason ? { escalationReason: reasons.escalationReason } : {}),
      ...(reasons.failureReason ? { failureReason: reasons.failureReason } : {}),
      ...(reasons.cancellationReason ? { cancellationReason: reasons.cancellationReason } : {}),
    }),
  })
}

/**
 * `/runs` without a database. Same contract as Postgres, so the CLI works
 * against a database-free API; the schema CRUD it replaces answered in another
 * shape and `adamant runs` failed on it. No worker claims these runs.
 */
export function createMemoryRunApiStore(
  options: {
    activity?: Pick<ActivityService, 'publish'>
    /**
     * Optional override for testing repository maintainer visibility or 403 refusals.
     * Defaults to owner-only visibility (`entry.userId === userId`).
     */
    canView?: (userId: string, entry: { userId: string; run: RunSummary }) => boolean
    canControl?: (userId: string, entry: { userId: string; run: RunSummary }) => boolean
  } = {},
): MemoryRunApiStore {
  const entries = new Map<string, MemoryEntry>()
  const idsByKey = new Map<string, string>()
  const keyOf = (repositoryId: string, idempotencyKey: string) =>
    JSON.stringify([repositoryId, idempotencyKey])

  const isVisible = (userId: string, entry: MemoryEntry): boolean =>
    options.canView ? options.canView(userId, entry) : entry.userId === userId

  const assertAuthorizedControl = (
    userId: string,
    entry: MemoryEntry,
    expectedVersion?: number,
  ) => {
    const allowed = options.canControl ? options.canControl(userId, entry) : entry.userId === userId
    if (!allowed) throw new RunDecisionForbiddenError()
    if (expectedVersion !== undefined && entry.run.version !== expectedVersion) {
      throw new RunVersionConflictError(expectedVersion, entry.run.version)
    }
  }

  return {
    async create(input) {
      const key = keyOf(input.repositoryId, input.idempotencyKey)
      const existing = entries.get(idsByKey.get(key) ?? '')
      if (existing) return { run: existing.run, created: false }

      const id = randomUUID()
      const now = new Date()
      const execution = input.execution ?? 'worker'
      const correlationId = normalizeCorrelationId(input.correlationId)
      const run = RunSummarySchema.parse({
        id,
        repositoryId: input.repositoryId,
        sourceSha: input.sourceSha,
        targetBranch: `adamant/${id}`,
        status: 'queued',
        kind: input.idempotencyKey.startsWith('conflict:') ? 'conflict' : 'ci',
        version: 1,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        execution,
      })
      const queued = {
        id: randomUUID(),
        runId: id,
        eventType: 'run.queued',
        payload: withCorrelationPayload(correlationId, {
          sourceSha: input.sourceSha,
          execution,
          ...(input.modelSettings ? { modelSettings: input.modelSettings } : {}),
        }),
        actorUserId: input.userId,
        createdAt: now,
      }
      entries.set(id, {
        run,
        userId: input.userId,
        key,
        events: [toAuditEvent(queued)],
        sandboxResults: [],
        patches: [],
        publication: null,
        triage: null,
        toolInvocations: [],
        hitlDecisions: [],
        workerMeta: {
          leaseOwner: null,
          leaseGeneration: 0,
          leasedUntil: null,
          heartbeatAt: null,
          recoveryCount: 0,
          hasUntestedCandidate: false,
        },
      })
      idsByKey.set(key, id)
      if (entries.size > MEMORY_RUN_LIMIT) {
        const [oldestId, oldest] = entries.entries().next().value ?? []
        if (oldestId && oldest) {
          entries.delete(oldestId)
          idsByKey.delete(oldest.key)
        }
      }
      options.activity?.publish(auditEvent(queued))
      return { run, created: true }
    },

    async list(userId, query) {
      const visible = [...entries.values()]
        .filter((entry) => isVisible(userId, entry))
        .reverse()
        .map(memorySummary)
      if (!query) return visible.slice(0, RUN_LIST_LIMIT)
      return filterAndPaginateRuns(visible, query).runs
    },

    async listPage(userId, query) {
      const visible = [...entries.values()]
        .filter((entry) => isVisible(userId, entry))
        .reverse()
        .map(memorySummary)
      return filterAndPaginateRuns(visible, query)
    },

    async stop(userId, runId, control) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry)) return null
      assertAuthorizedControl(userId, entry, control?.expectedVersion)
      if (!STOPPABLE.some((status) => status === entry.run.status)) {
        return { run: memorySummary(entry), stopped: false }
      }
      const now = new Date()
      const previousStatus = entry.run.status
      entry.workerMeta.leaseOwner = null
      entry.workerMeta.leasedUntil = null
      entry.workerMeta.heartbeatAt = null
      entry.run = RunSummarySchema.parse({
        ...entry.run,
        status: 'aborted',
        version: entry.run.version + 1,
        updatedAt: now.toISOString(),
      })
      const event = {
        id: randomUUID(),
        runId,
        eventType: 'run.stopped',
        payload: control?.reason
          ? { reason: redactText(control.reason).slice(0, 500), previousStatus }
          : { previousStatus },
        actorUserId: userId,
        createdAt: now,
      }
      entry.events.push(toAuditEvent(event))
      options.activity?.publish(auditEvent(event))
      return { run: memorySummary(entry), stopped: true }
    },

    async escalate(userId, runId, body) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry)) throw new RunNotFoundError()
      assertAuthorizedControl(userId, entry, body.expectedVersion)
      if (entry.run.status === 'awaiting_hitl') {
        return { run: memorySummary(entry), escalated: false }
      }
      if (!ESCALATABLE.some((status) => status === entry.run.status)) {
        throw new RunNotEscalateableError(entry.run.status)
      }
      const now = new Date()
      const previousStatus = entry.run.status
      const reason = redactText(body.reason).slice(0, 1000)
      entry.workerMeta.leaseOwner = null
      entry.workerMeta.leasedUntil = null
      entry.workerMeta.heartbeatAt = null
      entry.run = RunSummarySchema.parse({
        ...entry.run,
        status: 'awaiting_hitl',
        version: entry.run.version + 1,
        updatedAt: now.toISOString(),
      })
      const event = {
        id: randomUUID(),
        runId,
        eventType: 'run.escalated',
        payload: { reason, previousStatus, runVersion: entry.run.version - 1 },
        actorUserId: userId,
        createdAt: now,
      }
      entry.events.push(toAuditEvent(event))
      options.activity?.publish(auditEvent(event))
      return {
        run: RunSummarySchema.parse({ ...memorySummary(entry), escalationReason: reason }),
        escalated: true,
      }
    },

    async resume(userId, runId, control) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry)) return null
      assertAuthorizedControl(userId, entry, control?.expectedVersion)
      if (!RESUMABLE.some((status) => status === entry.run.status)) {
        return { run: memorySummary(entry), resumed: false }
      }
      const now = new Date()
      const previousStatus = entry.run.status
      entry.workerMeta.leaseOwner = null
      entry.workerMeta.leasedUntil = null
      entry.workerMeta.heartbeatAt = null
      entry.run = RunSummarySchema.parse({
        ...entry.run,
        status: 'queued',
        version: entry.run.version + 1,
        updatedAt: now.toISOString(),
      })
      const event = {
        id: randomUUID(),
        runId,
        eventType: 'run.resumed',
        payload: control?.reason
          ? { reason: redactText(control.reason).slice(0, 500), previousStatus }
          : { previousStatus },
        actorUserId: userId,
        createdAt: now,
      }
      entry.events.push(toAuditEvent(event))
      options.activity?.publish(auditEvent(event))
      return { run: memorySummary(entry), resumed: true }
    },

    async detail(userId, runId) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry)) return null
      const passed = entry.patches.findLast((patch) => patch.outcome === 'success')
      const mappedPatches: PatchAttemptSummary[] = entry.patches.map((patch) => ({
        id: patch.id,
        attemptNumber: patch.attemptNumber,
        candidateHash: patch.candidateHash,
        outcome: toPatchAttemptOutcome(patch.outcome),
        failureReason: patch.failureReason ? redactText(patch.failureReason).slice(0, 2000) : null,
        startedAt: patch.startedAt,
        finishedAt: patch.finishedAt,
        createdAt: patch.finishedAt ?? patch.startedAt,
      }))
      const mappedSandbox = entry.sandboxResults.map((result) => ({ ...result }))
      const latestPatch = passed ? toLatestPatch(passed.patchDiff) : null
      const worker = memoryWorkerLease(entry)
      const usage = aggregateRunUsage(entry.events, entry.toolInvocations)
      const baseSummary = memorySummary(entry)
      const evidenceSummary = buildEvidenceSummary({
        run: baseSummary,
        triage: entry.triage,
        sandboxResults: mappedSandbox,
        patchAttempts: mappedPatches,
        hitlDecisions: entry.hitlDecisions,
        auditEvents: entry.events,
        latestPatch,
        worker,
      })
      const observability = buildRunObservabilitySummary({
        run: {
          ...baseSummary,
          workerId: worker.leaseOwner,
        },
        auditEvents: entry.events,
        sandboxResults: mappedSandbox,
        prPublication: entry.publication,
        patchAttempts: mappedPatches,
        toolInvocations: entry.toolInvocations,
      })

      return RunDetailSchema.parse({
        run: RunSummarySchema.parse({
          ...baseSummary,
          ...(evidenceSummary.escalationReason
            ? { escalationReason: evidenceSummary.escalationReason }
            : {}),
          ...(evidenceSummary.failureReason
            ? { failureReason: evidenceSummary.failureReason }
            : {}),
          ...(evidenceSummary.cancellationReason
            ? { cancellationReason: evidenceSummary.cancellationReason }
            : {}),
        }),
        auditEvents: [...entry.events],
        sandboxResults: mappedSandbox,
        prPublication: entry.publication ? toPrPublication(entry.publication) : null,
        latestPatch,
        worker,
        triage: entry.triage,
        patchAttempts: mappedPatches,
        hitlDecisions: [...entry.hitlDecisions],
        usage,
        evidenceSummary,
        observability,
      })
    },

    async hitlDecision(_userId, _runId, _body) {
      // The memory store is used in local development without a database; HITL
      // decisions require the approvals and pr_publications tables that only
      // exist in Postgres. Callers must use createPostgresRunApiStore for HITL.
      throw new Error('hitlDecision is not supported in the in-memory run store')
    },

    // Keyed on (run, attempt) and rewritten in place, as the worker's upserts are.
    sandboxResult(runId, record) {
      const entry = entries.get(runId)
      if (!entry) return
      const commands = toSandboxCommands(record.commands)
      entry.sandboxResults = [
        ...entry.sandboxResults.filter((result) => result.attempt !== record.attemptNumber),
        {
          attempt: record.attemptNumber,
          verdict: record.verdict,
          durationMs: record.durationMs ?? null,
          createdAt: new Date().toISOString(),
          ...(record.candidateHash !== undefined ? { candidateHash: record.candidateHash } : {}),
          ...(record.baseSha !== undefined ? { baseSha: record.baseSha } : {}),
          ...(commands.length > 0 ? { commands } : {}),
          ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
          ...(record.artifactRef !== undefined
            ? {
                artifactRef: record.artifactRef
                  ? redactText(record.artifactRef).slice(0, 512)
                  : null,
              }
            : {}),
        },
      ]
    },

    patchAttempt(runId, record) {
      const entry = entries.get(runId)
      if (!entry) return
      const nowIso = new Date().toISOString()
      entry.patches = [
        ...entry.patches.filter((patch) => patch.attemptNumber !== record.attemptNumber),
        {
          id: randomUUID(),
          attemptNumber: record.attemptNumber,
          candidateHash: record.candidateHash ?? `sha256:attempt-${record.attemptNumber}`,
          outcome: record.outcome,
          failureReason: record.failureReason ?? null,
          patchDiff: record.patchDiff,
          startedAt: nowIso,
          finishedAt: nowIso,
        },
      ]
    },

    triageResult(runId, record) {
      const entry = entries.get(runId)
      if (!entry) return
      entry.triage = {
        id: randomUUID(),
        category: record.category,
        reasonCode: record.reasonCode,
        filePath: record.filePath ? redactText(record.filePath).slice(0, 512) : null,
        lineNumber: record.lineNumber ?? null,
        parsedError: record.parsedError ? redactText(record.parsedError).slice(0, 4000) : null,
        failingTests: (record.failingTests ?? []).map((t) => redactText(t).slice(0, 512)),
        createdAt: new Date().toISOString(),
      }
    },

    toolInvocation(runId, record) {
      const entry = entries.get(runId)
      if (!entry) return
      entry.toolInvocations.push({ toolName: record.toolName, outcome: record.outcome })
    },

    workerLease(runId, lease) {
      const entry = entries.get(runId)
      if (!entry) return
      if (lease.leaseOwner !== undefined) entry.workerMeta.leaseOwner = lease.leaseOwner
      if (lease.leaseGeneration !== undefined)
        entry.workerMeta.leaseGeneration = lease.leaseGeneration
      if (lease.leasedUntil !== undefined) {
        entry.workerMeta.leasedUntil =
          lease.leasedUntil instanceof Date ? lease.leasedUntil.toISOString() : lease.leasedUntil
      }
      if (lease.heartbeatAt !== undefined) {
        entry.workerMeta.heartbeatAt =
          lease.heartbeatAt instanceof Date ? lease.heartbeatAt.toISOString() : lease.heartbeatAt
      }
      if (lease.recoveryCount !== undefined) entry.workerMeta.recoveryCount = lease.recoveryCount
      if (lease.hasUntestedCandidate !== undefined) {
        entry.workerMeta.hasUntestedCandidate = lease.hasUntestedCandidate
      }
    },

    auditEvent(runId, record) {
      const entry = entries.get(runId)
      if (!entry) return
      entry.events.push(
        toAuditEvent({
          id: randomUUID(),
          runId,
          eventType: record.eventType,
          payload: record.payload,
          actorUserId: record.actorUserId ?? null,
          createdAt: new Date(),
        }),
      )
    },

    // One PR per run; the first publication stays, as the unique index keeps it.
    prPublication(runId, record) {
      const entry = entries.get(runId)
      if (!entry || entry.publication) return
      entry.publication = {
        number: record.prNumber,
        url: record.prUrl,
        headSha: record.headSha ?? null,
        body: record.body ?? null,
      }
    },

    async publishLocal(userId, runId, input) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry) || entry.userId !== userId) return null

      if (input.patch.length > PATCH_DIFF_MAX_LENGTH) {
        throw new PublishLocalRunError('patch_too_large', 'Patch exceeds the maximum allowed size')
      }

      const serverHash = createHash('sha256').update(input.patch).digest('hex')
      if (serverHash !== input.candidateHash.toLowerCase()) {
        throw new PublishLocalRunError(
          'hash_mismatch',
          'candidateHash does not match the server-computed SHA-256 of the patch',
        )
      }

      if (entry.run.execution !== 'local') {
        throw new PublishLocalRunError(
          'not_local_run',
          'Only runs with execution=local may publish via this endpoint',
        )
      }

      // Same order as the Postgres store: a retry after a successful publish is a 409.
      const hasSuccess = entry.patches.some((p) => p.outcome === 'success')
      if (hasSuccess) {
        throw new PublishLocalRunError(
          'already_published',
          'A passing patch has already been recorded for this run',
        )
      }

      if (!LOCAL_PUBLISHABLE.some((status) => status === entry.run.status)) {
        throw new PublishLocalRunError(
          'run_not_active',
          `Run is in status '${entry.run.status}' and no longer accepts publication`,
        )
      }

      const now = new Date()
      const nowIso = now.toISOString()
      entry.patches.push({
        id: randomUUID(),
        attemptNumber: 1,
        candidateHash: serverHash,
        outcome: 'success',
        failureReason: null,
        patchDiff: input.patch,
        startedAt: nowIso,
        finishedAt: nowIso,
      })

      entry.run = RunSummarySchema.parse({
        ...entry.run,
        status: 'awaiting_hitl',
        version: entry.run.version + 1,
        updatedAt: now.toISOString(),
      })

      const event = {
        id: randomUUID(),
        runId,
        eventType: 'run.local_patch_submitted',
        payload: {
          candidateHash: serverHash,
          ...(input.diagnosis ? { diagnosis: input.diagnosis } : {}),
          ...(input.plan ? { plan: input.plan } : {}),
        },
        actorUserId: userId,
        createdAt: now,
      }
      entry.events.push(toAuditEvent(event))

      return { run: memorySummary(entry) }
    },

    async ingestEvents(userId, runId, events) {
      const entry = entries.get(runId)
      if (!entry || !isVisible(userId, entry) || entry.userId !== userId) return null

      assertLocalRunnerEvents(events)
      assertLocalRun(entry.run.execution)

      if (events.length === 0) return { ingested: 0 }

      const now = new Date()
      for (const event of events) {
        entry.events.push(
          toAuditEvent({
            id: randomUUID(),
            runId,
            eventType: event.eventType,
            payload: event.payload,
            actorUserId: userId,
            createdAt: now,
          }),
        )
      }

      return { ingested: events.length }
    },

    async setLocalRunKind(userId, runId) {
      const entry = entries.get(runId)
      if (
        !entry ||
        !isVisible(userId, entry) ||
        entry.userId !== userId ||
        entry.run.execution !== 'local'
      )
        return null
      if (entry.run.kind === 'cd') return memorySummary(entry)
      if (entry.run.kind !== 'ci') return null
      entry.run = RunSummarySchema.parse({
        ...entry.run,
        kind: 'cd',
        version: entry.run.version + 1,
        updatedAt: new Date().toISOString(),
      })
      return memorySummary(entry)
    },
  }
}

export function createDefaultRunApiStore(): RunApiStore {
  const url = databaseUrl()
  if (!url) throw new Error('NEON_DATABASE_URL is required for run routes')
  return createPostgresRunApiStore(createDb(url))
}
