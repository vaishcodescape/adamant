import { createHash, randomUUID } from 'node:crypto'
import {
  type ConflictRepair,
  type HealModelSettings,
  type VulnerabilityRepair,
  type CodeVulnerabilityRepair,
} from '@adamant/contract'
import { asc, and, desc, eq, lt, ne, or, sql } from 'drizzle-orm'
import { carriedPrevious } from '../agent/repeated-diff.ts'
import { NO_CANDIDATE_HASH, redactText } from '../agent/recorder.ts'
import { reopenFindingsForDeadRun } from '../security/scan.ts'
import { type UntestedCandidate } from '../agent/sandbox-unavailable.ts'
import {
  resolveDurableGraphStepPayload,
  RunRepairMetadataError,
} from '../api/services/run-job-payload.ts'
import {
  approvals,
  auditEvents,
  createDb,
  githubInstallations,
  patchAttempts,
  prPublications,
  repositories,
  runs,
  sandboxResults,
  userIdentities,
  users,
  type Db,
} from '../db/client.ts'

export const LEASE_TTL_MS = 120_000 // 120 seconds
export const HEARTBEAT_INTERVAL_MS = 30_000 // 30 seconds
export const MAX_RECOVERIES = 3

export class FencedWorkerError extends Error {
  constructor(
    message = 'Active worker lease was lost, expired, or superseded by a newer generation',
  ) {
    super(message)
    this.name = 'FencedWorkerError'
  }
}

export class MissingWorkerLeaseError extends Error {
  constructor(runId: string) {
    super(`Missing required worker lease context for worker-managed run ${runId}`)
    this.name = 'MissingWorkerLeaseError'
  }
}

export class CandidateReplacementError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CandidateReplacementError'
  }
}

export interface ReplacePublishedCandidateInput {
  readonly runId: string
  readonly repositoryId: string
  readonly baseSha: string
  readonly newCandidateHash: string
  readonly newHeadSha: string
  readonly newBody?: string | null
  readonly prNumber: number
  readonly prUrl: string
  readonly leaseContext?: WorkerLeaseContext
  readonly expectedVersion?: number
  readonly attemptNumber?: number
  readonly maxAttempts?: number
}

export interface WorkerLeaseContext {
  readonly runId: string
  readonly workerId: string
  readonly leaseToken: string
  readonly leaseGeneration: number
  readonly leasedUntil: Date
}

/** Graph input loaded from a queued run. `source_sha` is the commit to check out. */
export type HealRun = {
  runId: string
  baseSha: string
  repositoryId: string
  owner: string
  name: string
  /** PR base branch. A SHA cannot be one, so it is read from the repo row. */
  defaultBranch: string
  installationId: string
  kind?: 'ci' | 'cd' | 'security' | 'conflict'
  conflictRepair?: ConflictRepair
  vulnerabilityRepair?: VulnerabilityRepair
  /** Set when this run repairs a source-code vulnerability found by the CWE scanner. */
  codeVulnerabilityRepair?: CodeVulnerabilityRepair
  /** Candidate hashes recorded across all attempts for this run. */
  candidateHashes?: readonly string[]
  /** The latest attempt an earlier pass of this run recorded: a resumed heal carries on from it. */
  previous?: {
    attemptNumber: number
    patch: string | null
    outcome: string
    reason: string | null
    /** Set when that attempt resubmitted a diff the sandbox already rejected. */
    repeatedDiff?: boolean
  }
  /** Correlation identifier propagated from intake for run tracing. */
  correlationId?: string
  /** US-08: Active worker lease context if leased. */
  lease?: WorkerLeaseContext
  /** US-08: Execution mode of the run ('worker' or 'local'). */
  execution?: 'worker' | 'local'
  /** US-08: Staged candidate diff and metadata for re-validation on recovery. */
  untestedCandidate?: UntestedCandidate | null
  /** E6-AUD-02: Durable model settings reconstructed for specialized/recovered runs. */
  modelSettings?: HealModelSettings
  /** E6-AUD-02: Fail-closed error recorded if specialized repair metadata is missing/corrupt. */
  repairMetadataError?: string
}

export type FinishedStatus = 'succeeded' | 'failed' | 'awaiting_hitl'

export interface ReclaimResult {
  readonly reclaimed: readonly string[]
  readonly failed: readonly string[]
}

export interface ReclaimExpiredLeasesOptions {
  readonly now?: Date
  readonly maxRecoveries?: number
  readonly limit?: number
  readonly enqueueJob?: (
    executor: Pick<Db, 'execute'>,
    runId: string,
    payload?: Record<string, unknown>,
  ) => Promise<void>
}

export type RunStore = {
  loadRun: (runId: string) => Promise<HealRun | null>
  markRunning: (runId: string, retry: boolean, workerId?: string) => Promise<boolean>
  acquireLease: (
    runId: string,
    workerId: string,
    options?: { ttlMs?: number; now?: Date; retry?: boolean },
  ) => Promise<WorkerLeaseContext | null>
  assertActiveLease: (context: WorkerLeaseContext, now?: Date) => Promise<void>
  releaseLease: (
    context: WorkerLeaseContext,
    options?: {
      terminalStatus?: FinishedStatus
      nextStatus?: 'queued'
      reason?: string | undefined
      now?: Date
    },
  ) => Promise<boolean>
  renewLease?: (
    context: WorkerLeaseContext,
    options?: { ttlMs?: number; now?: Date },
  ) => Promise<boolean>
  reclaimExpiredLeases?: (options?: ReclaimExpiredLeasesOptions) => Promise<ReclaimResult>
  /** `reason` is why a run failed outside the graph, such as a missing key. */
  markFinished: (
    runId: string,
    status: FinishedStatus,
    reason?: string,
    context?: WorkerLeaseContext,
  ) => Promise<void>
  /** An attempt that threw and will be retried by the queue. The status does not change. */
  recordAttemptFailure: (runId: string, attempt: number, reason: string) => Promise<void>
  /**
   * Every provider the heal may use is at a limit: back to `queued` until `resumeAt`, when the
   * queue runs it again. False when the run was stopped meanwhile and must not be queued.
   */
  deferRun: (
    runId: string,
    deferral: { provider: string | null; resumeAt: Date; reason: string },
    context?: WorkerLeaseContext,
  ) => Promise<boolean>
  /**
   * Whether this run may merge its own PR. The terminal's approval mode decides: the
   * mode of whoever started the run with /trigger, else of the Adamant user signed in
   * with the GitHub account that owns the repository. With neither (an organization's
   * repository, or an owner who never signed in) it merges, as the product does.
   */
  autoMerge: (runId: string) => Promise<boolean>
  /**
   * The Adamant user a run is for, by the same rule: whoever started it, else the user signed in
   * with the GitHub account that owns or installed the repository. Null when there is none.
   */
  runOwner: (runId: string) => Promise<string | null>
  /** Stopped from the desktop app: the run publishes, pushes and merges nothing more. */
  isStopped: (runId: string) => Promise<boolean>
  /** Updates the run kind ('ci', 'cd', 'security', 'conflict') in the database. */
  setRunKind?: (
    runId: string,
    kind: 'ci' | 'cd' | 'security' | 'conflict',
    context?: WorkerLeaseContext,
  ) => Promise<void>
  /** Authorized candidate replacement: updates publication record and invalidates old approval. */
  replacePublishedCandidate?: (input: ReplacePublishedCandidateInput) => Promise<{ id: string }>
}

// Enough to say what broke; the worker log has the stack.
const MAX_REASON_LENGTH = 500

/** The longest a heal can plausibly be `running`: its tools time out in minutes, not hours. */
export const ABANDONED_RUN_AGE_MS = 8 * 60 * 60_000

const ABANDONED_REASON = 'The worker stopped before this heal finished. Start it again to retry.'

/**
 * Fails runs left `running` by a worker that died: a crash on the queue's last attempt never
 * reaches the catch that would mark the run, and the queue does not pick that job up again.
 * Returns how many it ended.
 */
export async function failAbandonedRuns(
  db: Db,
  maxAgeMs = ABANDONED_RUN_AGE_MS,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeMs)
  return db.transaction(async (tx) => {
    const ended = await tx
      .update(runs)
      .set({
        status: 'failed',
        leaseOwner: null,
        leaseToken: null,
        leasedUntil: null,
        heartbeatAt: null,
        updatedAt: now,
        version: sql`${runs.version} + 1`,
      })
      .where(and(eq(runs.status, 'running'), lt(runs.updatedAt, cutoff)))
      .returning({ id: runs.id })
    if (ended.length > 0) {
      await tx.insert(auditEvents).values(
        ended.map((run) => ({
          runId: run.id,
          eventType: 'run.failed',
          payload: { reason: ABANDONED_REASON },
        })),
      )
      for (const run of ended) await reopenFindingsForDeadRun(tx, run.id, now)
    }
    return ended.length
  })
}

/**
 * Atomically acquires a lease on a queued (or reclaimable/retried) run for this worker.
 * Returns the active lease context on success, or null if the run could not be claimed.
 */
export async function acquireLease(
  db: Db,
  runId: string,
  workerId: string,
  options?: { ttlMs?: number; now?: Date; retry?: boolean },
): Promise<WorkerLeaseContext | null> {
  const now = options?.now ?? new Date()
  const ttlMs = options?.ttlMs ?? LEASE_TTL_MS
  const retry = options?.retry ?? false
  const leasedUntil = new Date(now.getTime() + ttlMs)
  const leaseToken = randomUUID()

  return db.transaction(async (tx) => {
    const rows = await tx
      .update(runs)
      .set({
        status: 'running',
        leaseOwner: workerId,
        leaseToken,
        leaseGeneration: sql`${runs.leaseGeneration} + 1`,
        leasedUntil,
        heartbeatAt: now,
        updatedAt: now,
        version: sql`${runs.version} + 1`,
      })
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.execution, 'worker'),
          or(
            eq(runs.status, 'queued'),
            and(
              eq(runs.status, 'running'),
              or(
                sql`${runs.leasedUntil} IS NULL`,
                lt(runs.leasedUntil, now),
                eq(runs.leasedUntil, now),
              ),
            ),
          ),
        ),
      )
      .returning({
        id: runs.id,
        leaseGeneration: runs.leaseGeneration,
      })

    const row = rows[0]
    if (!row) return null

    await tx.insert(auditEvents).values({
      runId,
      eventType: 'run.started',
      payload: {
        retry,
        workerId,
        leaseGeneration: row.leaseGeneration,
      },
    })

    return {
      runId,
      workerId,
      leaseToken,
      leaseGeneration: row.leaseGeneration,
      leasedUntil,
    }
  })
}

type LeaseRow = {
  id: string
  status: string
  leaseOwner: string | null
  leaseToken: string | null
  leaseGeneration: number
  leasedUntil: Date | null
}

function verifyLeaseMatch(row: LeaseRow | undefined, context: WorkerLeaseContext, now: Date): void {
  if (!row) {
    throw new FencedWorkerError(`Run ${context.runId} not found`)
  }
  if (row.status !== 'running') {
    throw new FencedWorkerError(
      `Run ${context.runId} is no longer running (current status: ${row.status})`,
    )
  }
  if (row.leaseOwner !== context.workerId) {
    throw new FencedWorkerError(
      `Worker ${context.workerId} lost lease to owner ${row.leaseOwner ?? 'none'}`,
    )
  }
  if (row.leaseToken !== context.leaseToken) {
    throw new FencedWorkerError(
      `Worker ${context.workerId} lease token ${context.leaseToken} does not match active token ${row.leaseToken ?? 'none'}`,
    )
  }
  if (row.leaseGeneration !== context.leaseGeneration) {
    throw new FencedWorkerError(
      `Worker ${context.workerId} lease generation ${context.leaseGeneration} was superseded by generation ${row.leaseGeneration}`,
    )
  }
  if (!row.leasedUntil || row.leasedUntil.getTime() <= now.getTime()) {
    throw new FencedWorkerError(
      `Worker ${context.workerId} lease expired at ${row.leasedUntil?.toISOString() ?? 'unknown'} (current time: ${now.toISOString()})`,
    )
  }
}

/**
 * Asserts that the worker still holds a valid, active lease on the run.
 * Performs a row-level read lock (FOR SHARE) to prevent concurrent sweep from
 * revoking the lease between assertion and caller write. Throws FencedWorkerError
 * if the lease has expired, changed ownership, or advanced generation.
 */
export async function assertActiveLease(
  db: { select: Db['select'] },
  context: WorkerLeaseContext,
  now = new Date(),
): Promise<void> {
  // FOR SHARE: holds a shared row lock for the duration of the caller's
  // transaction, preventing a concurrent sweep from revoking the lease
  // between this assertion and the caller's subsequent write.
  const rows = await db
    .select({
      id: runs.id,
      status: runs.status,
      leaseOwner: runs.leaseOwner,
      leaseToken: runs.leaseToken,
      leaseGeneration: runs.leaseGeneration,
      leasedUntil: runs.leasedUntil,
    })
    .from(runs)
    .where(eq(runs.id, context.runId))
    .for('share')
    .limit(1)

  verifyLeaseMatch(rows[0], context, now)
}

/**
 * Safely releases a worker's lease upon clean completion, terminal failure, or transient retry.
 * Only clears lease columns if the leaseToken, leaseOwner, and leaseGeneration match,
 * preventing a stale worker from releasing a newer worker's lease.
 */
export async function releaseLease(
  db: Db,
  context: WorkerLeaseContext,
  options?: {
    terminalStatus?: FinishedStatus
    nextStatus?: 'queued'
    reason?: string | undefined
    now?: Date
  },
): Promise<boolean> {
  const now = options?.now ?? new Date()
  const terminalStatus = options?.terminalStatus
  const nextStatus = terminalStatus ?? options?.nextStatus

  return db.transaction(async (tx) => {
    const updateSet: Record<string, unknown> = {
      leaseOwner: null,
      leaseToken: null,
      leasedUntil: null,
      heartbeatAt: null,
      updatedAt: now,
      version: sql`${runs.version} + 1`,
    }

    if (nextStatus) {
      updateSet.status = nextStatus
    }

    const rows = await tx
      .update(runs)
      .set(updateSet)
      .where(
        and(
          eq(runs.id, context.runId),
          eq(runs.leaseOwner, context.workerId),
          eq(runs.leaseToken, context.leaseToken),
          eq(runs.leaseGeneration, context.leaseGeneration),
          nextStatus === 'queued' ? eq(runs.status, 'running') : ne(runs.status, 'aborted'),
          terminalStatus && terminalStatus !== 'succeeded'
            ? ne(runs.status, 'succeeded')
            : undefined,
        ),
      )
      .returning({ id: runs.id })

    if (rows.length !== 1) return false

    if (terminalStatus) {
      await tx.insert(auditEvents).values({
        runId: context.runId,
        eventType: `run.${terminalStatus}`,
        payload: options?.reason
          ? { reason: redactText(options.reason).slice(0, MAX_REASON_LENGTH) }
          : {},
      })
      if (terminalStatus === 'failed') await reopenFindingsForDeadRun(tx, context.runId, now)
    }

    return true
  })
}

/**
 * Renews an active worker lease by extending leasedUntil and updating heartbeatAt.
 * Uses atomic CAS matching (id, status='running', leaseOwner, leaseToken, leaseGeneration).
 * Returns true if the lease was successfully renewed, or false if it was lost/superseded.
 */
export async function renewLease(
  db: Db,
  context: WorkerLeaseContext,
  options?: { ttlMs?: number; now?: Date },
): Promise<boolean> {
  const now = options?.now ?? new Date()
  const ttlMs = options?.ttlMs ?? LEASE_TTL_MS
  const leasedUntil = new Date(now.getTime() + ttlMs)

  const rows = await db
    .update(runs)
    .set({
      leasedUntil,
      heartbeatAt: now,
      updatedAt: now,
      version: sql`${runs.version} + 1`,
    })
    .where(
      and(
        eq(runs.id, context.runId),
        eq(runs.status, 'running'),
        eq(runs.leaseOwner, context.workerId),
        eq(runs.leaseToken, context.leaseToken),
        eq(runs.leaseGeneration, context.leaseGeneration),
      ),
    )
    .returning({ id: runs.id })

  return rows.length === 1
}

/**
 * Sweeps runs table for expired worker leases (status = 'running' AND leased_until <= now AND execution = 'worker').
 * Executes in a single ACID transaction with row-level locking (FOR UPDATE SKIP LOCKED).
 * If recoveryCount < maxRecoveries (default 3):
 *   - transitions status to 'queued'
 *   - increments recoveryCount
 *   - clears lease columns
 *   - records 'run.reclaimed' audit event
 *   - enqueues replacement graph_step job
 * If recoveryCount >= maxRecoveries:
 *   - transitions status to 'failed'
 *   - clears lease columns
 *   - records 'run.failed' audit event (recovery limit exceeded)
 */
export async function reclaimExpiredLeases(
  db: Db,
  options?: ReclaimExpiredLeasesOptions,
): Promise<ReclaimResult> {
  const now = options?.now ?? new Date()
  const maxRecoveries = options?.maxRecoveries ?? MAX_RECOVERIES
  const limit = options?.limit ?? 10

  return db.transaction(async (tx) => {
    const expiredRows = await tx
      .select({
        id: runs.id,
        kind: runs.kind,
        repositoryId: runs.repositoryId,
        sourceSha: runs.sourceSha,
        idempotencyKey: runs.idempotencyKey,
        recoveryCount: runs.recoveryCount,
      })
      .from(runs)
      .where(
        and(
          eq(runs.status, 'running'),
          eq(runs.execution, 'worker'),
          sql`${runs.leasedUntil} IS NOT NULL`,
          or(lt(runs.leasedUntil, now), eq(runs.leasedUntil, now)),
        ),
      )
      .for('update', { skipLocked: true })
      .limit(limit)
    if (expiredRows.length === 0) {
      return { reclaimed: [], failed: [] }
    }

    const reclaimed: string[] = []
    const failed: string[] = []

    for (const row of expiredRows) {
      if (row.recoveryCount < maxRecoveries) {
        let resolvedJobPayload: Record<string, unknown> = { runId: row.id }
        if (typeof row.kind === 'string') {
          try {
            const durable = await resolveDurableGraphStepPayload(
              tx as unknown as Pick<Db, 'select'>,
              {
                id: row.id,
                kind: row.kind,
                repositoryId: row.repositoryId,
                sourceSha: row.sourceSha,
                idempotencyKey: row.idempotencyKey,
              },
            )
            resolvedJobPayload = {
              runId: row.id,
              ...durable,
            }
          } catch (error: unknown) {
            // Anything else (a query error) aborts the transaction: rethrow so the batch rolls
            // back and the next sweep retries, instead of failing runs in an aborted transaction.
            if (!(error instanceof RunRepairMetadataError)) throw error
            // A plain heal needs no repair metadata; it was re-queued on its run id alone before.
            if (row.kind !== 'conflict' && row.kind !== 'security') {
              resolvedJobPayload = { runId: row.id }
            } else {
              await tx
                .update(runs)
                .set({
                  status: 'failed',
                  leaseOwner: null,
                  leaseToken: null,
                  leasedUntil: null,
                  heartbeatAt: null,
                  updatedAt: now,
                  version: sql`${runs.version} + 1`,
                })
                .where(eq(runs.id, row.id))

              await tx.insert(auditEvents).values({
                runId: row.id,
                eventType: 'run.failed',
                payload: {
                  recoveryCount: row.recoveryCount,
                  reason: redactText(error.message).slice(0, MAX_REASON_LENGTH),
                  failureCode: error.reason,
                },
              })
              await reopenFindingsForDeadRun(tx, row.id, now)

              failed.push(row.id)
              continue
            }
          }
        }

        const nextRecoveryCount = row.recoveryCount + 1
        await tx
          .update(runs)
          .set({
            status: 'queued',
            leaseOwner: null,
            leaseToken: null,
            leasedUntil: null,
            heartbeatAt: null,
            recoveryCount: nextRecoveryCount,
            updatedAt: now,
            version: sql`${runs.version} + 1`,
          })
          .where(eq(runs.id, row.id))

        await tx.insert(auditEvents).values({
          runId: row.id,
          eventType: 'run.reclaimed',
          payload: {
            recoveryCount: nextRecoveryCount,
            reason: 'Worker lease expired; reclaimed by supervisor',
          },
        })

        if (options?.enqueueJob) {
          await options.enqueueJob(tx, row.id, resolvedJobPayload)
        } else {
          await tx.execute(sql`select graphile_worker.add_job(
            'graph_step',
            ${JSON.stringify(resolvedJobPayload)}::json,
            job_key := ${row.id},
            job_key_mode := 'replace',
            max_attempts := 3
          )`)
        }

        reclaimed.push(row.id)
      } else {
        await tx
          .update(runs)
          .set({
            status: 'failed',
            leaseOwner: null,
            leaseToken: null,
            leasedUntil: null,
            heartbeatAt: null,
            updatedAt: now,
            version: sql`${runs.version} + 1`,
          })
          .where(eq(runs.id, row.id))

        await tx.insert(auditEvents).values({
          runId: row.id,
          eventType: 'run.failed',
          payload: {
            recoveryCount: row.recoveryCount,
            reason: `Worker terminated repeatedly (recovery limit of ${maxRecoveries} exceeded)`,
          },
        })
        await reopenFindingsForDeadRun(tx, row.id, now)

        failed.push(row.id)
      }
    }

    return { reclaimed, failed }
  })
}

export function createRunStore(db: Db): RunStore {
  // Named, not `this`: the worker spreads these into its dependencies and calls them unbound.
  const store: RunStore = {
    async loadRun(runId) {
      const rows = await db
        .select({
          runId: runs.id,
          baseSha: runs.sourceSha,
          kind: runs.kind,
          execution: runs.execution,
          idempotencyKey: runs.idempotencyKey,
          repositoryId: runs.repositoryId,
          owner: repositories.owner,
          name: repositories.name,
          defaultBranch: repositories.defaultBranch,
          installationId: githubInstallations.githubInstallationId,
          leaseOwner: runs.leaseOwner,
          leaseToken: runs.leaseToken,
          leaseGeneration: runs.leaseGeneration,
          leasedUntil: runs.leasedUntil,
          untestedCandidate: runs.untestedCandidate,
        })
        .from(runs)
        .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
        .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
        .where(eq(runs.id, runId))
        .limit(1)

      const row = rows[0]
      if (!row) return null

      const previousAttempts = await db
        .select({
          attemptNumber: patchAttempts.attemptNumber,
          candidateHash: patchAttempts.candidateHash,
          outcome: patchAttempts.outcome,
          patch: patchAttempts.patchDiff,
          reason: patchAttempts.failureReason,
        })
        .from(patchAttempts)
        .where(eq(patchAttempts.runId, runId))
        .orderBy(asc(patchAttempts.attemptNumber))
      // A string of identical diffs stores only "identical to rejected candidate" on the latest
      // row. Carry the sandbox result from the attempt that was actually tested.
      const last = carriedPrevious(previousAttempts)

      const emptyPatchHash = createHash('sha256').update('').digest('hex')
      // Only candidates that were refused count as repeats. One that passed (and then failed to
      // publish) must be allowed to run again when the heal is retried, or the retry is spent
      // on a "duplicate" of the very fix it needs.
      const candidateHashes = previousAttempts
        .filter((row) => row.outcome !== 'success')
        .map((row) => row.candidateHash)
        .filter(
          (h): h is string =>
            Boolean(h && h.trim()) &&
            h !== NO_CANDIDATE_HASH &&
            h !== emptyPatchHash &&
            /^[0-9a-f]{64}$/i.test(h),
        )

      const lease: WorkerLeaseContext | undefined =
        row.leaseOwner && row.leaseToken && row.leasedUntil
          ? {
              runId: row.runId,
              workerId: row.leaseOwner,
              leaseToken: row.leaseToken,
              leaseGeneration: row.leaseGeneration ?? 0,
              leasedUntil: row.leasedUntil,
            }
          : undefined

      let durablePayload: Awaited<ReturnType<typeof resolveDurableGraphStepPayload>> | undefined
      let repairMetadataError: string | undefined
      if (row.kind === 'conflict' || row.kind === 'security') {
        try {
          durablePayload = await resolveDurableGraphStepPayload(db, {
            id: row.runId,
            kind: row.kind,
            repositoryId: row.repositoryId,
            sourceSha: row.baseSha,
            idempotencyKey: row.idempotencyKey ?? null,
          })
        } catch (error: unknown) {
          repairMetadataError =
            error instanceof Error ? error.message : 'Missing or corrupt repair metadata'
        }
      }

      return {
        ...(last ? { previous: last } : {}),
        ...(lease ? { lease } : {}),
        ...(durablePayload?.modelSettings ? { modelSettings: durablePayload.modelSettings } : {}),
        ...(durablePayload?.conflictRepair
          ? { conflictRepair: durablePayload.conflictRepair }
          : {}),
        ...(durablePayload?.vulnerabilityRepair
          ? { vulnerabilityRepair: durablePayload.vulnerabilityRepair }
          : {}),
        ...(durablePayload?.codeVulnerabilityRepair
          ? { codeVulnerabilityRepair: durablePayload.codeVulnerabilityRepair }
          : {}),
        ...(repairMetadataError ? { repairMetadataError } : {}),
        candidateHashes,
        runId: row.runId,
        baseSha: row.baseSha,
        kind: row.kind as 'ci' | 'cd' | 'security' | 'conflict',
        execution: (row.execution as 'worker' | 'local' | null) ?? 'worker',
        repositoryId: row.repositoryId,
        owner: row.owner,
        name: row.name,
        defaultBranch: row.defaultBranch,
        installationId: String(row.installationId),
        untestedCandidate: (row.untestedCandidate as UntestedCandidate | null) ?? null,
      }
    },

    // Status changes are audited in the same transaction, so `adamant watch`
    // and `adamant run` show a run start and end even when the graph never
    // reaches a tool (a missing key, an unreachable installation).
    markRunning(runId, retry, workerId) {
      if (workerId) {
        return acquireLease(db, runId, workerId, { retry }).then((lease) => lease !== null)
      }
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(runs)
          .set({ status: 'running', updatedAt: new Date(), version: sql`${runs.version} + 1` })
          .where(
            and(
              eq(runs.id, runId),
              eq(runs.execution, 'local'),
              retry
                ? or(eq(runs.status, 'queued'), eq(runs.status, 'running'))
                : eq(runs.status, 'queued'),
            ),
          )
          .returning({ id: runs.id })
        if (rows.length !== 1) return false
        await tx.insert(auditEvents).values({ runId, eventType: 'run.started', payload: { retry } })
        return true
      })
    },

    acquireLease(runId, workerId, options) {
      return acquireLease(db, runId, workerId, options)
    },

    assertActiveLease(context, now) {
      return assertActiveLease(db, context, now)
    },

    releaseLease(context, options) {
      return releaseLease(db, context, options)
    },

    renewLease(context, options) {
      return renewLease(db, context, options)
    },

    reclaimExpiredLeases(options) {
      return reclaimExpiredLeases(db, options)
    },

    async markFinished(runId, status, reason, context) {
      if (context) {
        const released = await releaseLease(db, context, {
          terminalStatus: status,
          ...(reason !== undefined ? { reason } : {}),
        })
        if (!released) {
          throw new FencedWorkerError(
            `Worker ${context.workerId} cannot finish run ${runId}; lease was lost or superseded`,
          )
        }
        return
      }

      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({
            execution: runs.execution,
            leaseOwner: runs.leaseOwner,
          })
          .from(runs)
          .where(eq(runs.id, runId))
          .limit(1)

        if (existing?.execution === 'worker') {
          throw new FencedWorkerError(
            `Cannot mark worker-managed run ${runId} finished without active lease context`,
          )
        }

        // A run stopped while the graph was working stays stopped; its late result is dropped.
        if (!(await setStatus(tx, runId, status))) return
        await tx.insert(auditEvents).values({
          runId,
          eventType: `run.${status}`,
          // Error text can quote a token; it is redacted like any audit payload.
          payload: reason ? { reason: redactText(reason).slice(0, MAX_REASON_LENGTH) } : {},
        })
        if (status === 'failed') await reopenFindingsForDeadRun(tx, runId)
      })
    },

    deferRun(runId, deferral, context) {
      return deferRun(db, runId, deferral, context)
    },

    async isStopped(runId) {
      const rows = await db
        .select({ status: runs.status })
        .from(runs)
        .where(eq(runs.id, runId))
        .limit(1)
      return rows[0]?.status === 'aborted'
    },

    async recordAttemptFailure(runId, attempt, reason) {
      await db.insert(auditEvents).values({
        runId,
        eventType: 'run.attempt_failed',
        payload: { attempt, reason: redactText(reason).slice(0, MAX_REASON_LENGTH) },
      })
    },

    async runOwner(runId) {
      const owners = await db
        .select({
          createdBy: runs.createdByUserId,
          accountGithubId: githubInstallations.accountGithubId,
          installedByGithubId: githubInstallations.installedByGithubId,
        })
        .from(runs)
        .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
        .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
        .where(eq(runs.id, runId))
        .limit(1)
      const owner = owners[0]
      if (!owner) return null
      if (owner.createdBy) return owner.createdBy
      // A personal installation's account is a person who can sign in. An
      // organization never signs in, so its installer is the one whose settings
      // apply; without that, manual mode was ignored on every org repository.
      for (const githubId of [owner.accountGithubId, owner.installedByGithubId]) {
        if (githubId === null) continue
        const rows = await db
          .select({ userId: userIdentities.userId })
          .from(userIdentities)
          .where(
            and(
              eq(userIdentities.provider, 'github'),
              eq(userIdentities.providerUserId, String(githubId)),
            ),
          )
          .limit(1)
        if (rows[0]) return rows[0].userId
      }
      return null
    },

    async autoMerge(runId) {
      const userId = await store.runOwner(runId)
      if (userId === null) return true
      const rows = await db
        .select({ autoMerge: users.autoMerge })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
      return rows[0]?.autoMerge ?? true
    },

    async setRunKind(runId, kind, context) {
      return setRunKind(db, runId, kind, context)
    },

    async replacePublishedCandidate(input) {
      return replacePublishedCandidate(db, input)
    },
  }
  return store
}

type LockedRunRow = LeaseRow & {
  execution: string
  kind: string
  version: number
}

async function lockRunForMutation(
  tx: Parameters<Parameters<Db['transaction']>[0]>[0],
  runId: string,
): Promise<LockedRunRow | undefined> {
  const [row] = await tx
    .select({
      id: runs.id,
      execution: runs.execution,
      status: runs.status,
      kind: runs.kind,
      version: runs.version,
      leaseOwner: runs.leaseOwner,
      leaseToken: runs.leaseToken,
      leaseGeneration: runs.leaseGeneration,
      leasedUntil: runs.leasedUntil,
    })
    .from(runs)
    .where(eq(runs.id, runId))
    .for('update')
    .limit(1)
  return row
}

/**
 * Atomically defers a run back to `queued` until `resumeAt` and records the deferral audit event.
 * Worker-executed runs require an active matching `WorkerLeaseContext`; stale or missing leases
 * fail closed without mutating the run. Local runs (`execution = 'local'`) require no worker lease.
 */
export async function deferRun(
  db: Db,
  runId: string,
  deferral: { provider: string | null; resumeAt: Date; reason: string },
  context?: WorkerLeaseContext,
  options?: { now?: Date },
): Promise<boolean> {
  const now = options?.now ?? new Date()

  return db.transaction(async (tx) => {
    const run = await lockRunForMutation(tx, runId)
    if (!run || run.status === 'aborted') {
      return false
    }

    if (run.execution === 'worker') {
      if (!context) {
        throw new MissingWorkerLeaseError(runId)
      }
      if (context.runId !== runId) {
        throw new FencedWorkerError(
          `Lease context runId ${context.runId} does not match target run ${runId}`,
        )
      }
      verifyLeaseMatch(run, context, now)

      const rows = await tx
        .update(runs)
        .set({
          status: 'queued',
          leaseOwner: null,
          leaseToken: null,
          leasedUntil: null,
          heartbeatAt: null,
          updatedAt: now,
          version: sql`${runs.version} + 1`,
        })
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.execution, 'worker'),
            eq(runs.status, 'running'),
            eq(runs.leaseOwner, context.workerId),
            eq(runs.leaseToken, context.leaseToken),
            eq(runs.leaseGeneration, context.leaseGeneration),
            eq(runs.version, run.version),
          ),
        )
        .returning({ id: runs.id })

      if (rows.length !== 1) {
        throw new FencedWorkerError(
          `Worker ${context.workerId} lost active lease while deferring run ${runId}`,
        )
      }
    } else {
      const rows = await tx
        .update(runs)
        .set({
          status: 'queued',
          leaseOwner: null,
          leaseToken: null,
          leasedUntil: null,
          heartbeatAt: null,
          updatedAt: now,
          version: sql`${runs.version} + 1`,
        })
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.execution, 'local'),
            eq(runs.status, 'running'),
            eq(runs.version, run.version),
          ),
        )
        .returning({ id: runs.id })

      if (rows.length !== 1) {
        return false
      }
    }

    await tx.insert(auditEvents).values({
      runId,
      // No provider means the sandbox could not run, not that a model hit a limit.
      eventType: deferral.provider === null ? 'run.sandbox_unavailable' : 'run.limited',
      payload: {
        ...(deferral.provider === null ? {} : { provider: deferral.provider }),
        resumeAt: deferral.resumeAt.toISOString(),
        reason: redactText(deferral.reason).slice(0, MAX_REASON_LENGTH),
      },
    })
    return true
  })
}

/**
 * Atomically updates a run's kind ('ci' | 'cd' | 'security' | 'conflict') with lease fencing.
 * Worker-executed runs require an active matching `WorkerLeaseContext`.
 */
export async function setRunKind(
  db: Db,
  runId: string,
  kind: 'ci' | 'cd' | 'security' | 'conflict',
  context?: WorkerLeaseContext,
  options?: { now?: Date },
): Promise<void> {
  const now = options?.now ?? new Date()

  await db.transaction(async (tx) => {
    const run = await lockRunForMutation(tx, runId)
    if (!run) {
      throw new FencedWorkerError(`Run ${runId} not found`)
    }

    if (run.execution === 'worker') {
      if (!context) {
        throw new MissingWorkerLeaseError(runId)
      }
      if (context.runId !== runId) {
        throw new FencedWorkerError(
          `Lease context runId ${context.runId} does not match target run ${runId}`,
        )
      }
      verifyLeaseMatch(run, context, now)

      const rows = await tx
        .update(runs)
        .set({
          kind,
          updatedAt: now,
          version: sql`${runs.version} + 1`,
        })
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.execution, 'worker'),
            eq(runs.status, 'running'),
            eq(runs.leaseOwner, context.workerId),
            eq(runs.leaseToken, context.leaseToken),
            eq(runs.leaseGeneration, context.leaseGeneration),
            eq(runs.version, run.version),
          ),
        )
        .returning({ id: runs.id })

      if (rows.length !== 1) {
        throw new FencedWorkerError(
          `Worker ${context.workerId} lost active lease while setting kind for run ${runId}`,
        )
      }
    } else {
      const rows = await tx
        .update(runs)
        .set({
          kind,
          updatedAt: now,
          version: sql`${runs.version} + 1`,
        })
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.execution, 'local'),
            ne(runs.status, 'aborted'),
            eq(runs.version, run.version),
          ),
        )
        .returning({ id: runs.id })

      if (rows.length !== 1) {
        throw new FencedWorkerError(`Failed to set kind for local run ${runId} (aborted or stale)`)
      }
    }

    await tx.insert(auditEvents).values({
      runId,
      eventType: 'run.kind_updated',
      payload: {
        previousKind: run.kind,
        kind,
      },
    })
  })
}

export async function replacePublishedCandidate(
  db: Db,
  input: ReplacePublishedCandidateInput,
): Promise<{ id: string }> {
  const maxAttempts = input.maxAttempts ?? 4
  if (input.attemptNumber !== undefined && input.attemptNumber > maxAttempts) {
    throw new CandidateReplacementError(
      `Attempt ${input.attemptNumber} exceeds maximum allowed attempts (${maxAttempts})`,
    )
  }

  return await db.transaction(async (tx) => {
    // 1. Fetch persisted run record to determine execution mode and current version
    const [run] = await tx
      .select({
        id: runs.id,
        execution: runs.execution,
        version: runs.version,
        status: runs.status,
      })
      .from(runs)
      .where(eq(runs.id, input.runId))
      .for('update')

    if (!run) {
      throw new CandidateReplacementError(`Run ${input.runId} not found`)
    }

    // 2. Lease assertion: determine execution mode from persisted run record
    if (run.execution === 'worker') {
      if (!input.leaseContext) {
        throw new FencedWorkerError(
          `replacePublishedCandidate on worker-executed run ${input.runId} requires an active lease context`,
        )
      }
      await assertActiveLease(tx, input.leaseContext)
    }

    // 3. Version CAS check
    if (input.expectedVersion !== undefined && run.version !== input.expectedVersion) {
      throw new CandidateReplacementError(
        `Run version mismatch: expected ${input.expectedVersion}, got ${run.version}`,
      )
    }

    // 4. Passing sandbox verdict check for replacement candidate
    const [verdict] = await tx
      .select({ id: sandboxResults.id })
      .from(sandboxResults)
      .where(
        and(
          eq(sandboxResults.runId, input.runId),
          eq(sandboxResults.candidateHash, input.newCandidateHash),
          eq(sandboxResults.verdict, 'pass'),
        ),
      )
      .limit(1)

    if (!verdict) {
      throw new CandidateReplacementError(
        `No passing sandbox verdict found for candidate ${input.newCandidateHash} on run ${input.runId}`,
      )
    }

    // 5. Soft-invalidate any active approvals
    await tx
      .update(approvals)
      .set({
        status: 'invalidated',
        invalidatedReason: 'candidate_changed',
        invalidatedAt: new Date(),
      })
      .where(and(eq(approvals.runId, input.runId), eq(approvals.status, 'active')))

    // 6. Version-checked atomic update of the `runs` row
    const newVersion = run.version + 1
    await tx
      .update(runs)
      .set({
        version: newVersion,
        updatedAt: new Date(),
      })
      .where(and(eq(runs.id, input.runId), eq(runs.version, run.version)))

    // 7. Update pr_publications with PR number immutability protection
    const result = await tx.execute<{ id: string }>(sql`
      UPDATE pr_publications SET
        candidate_hash = ${input.newCandidateHash},
        head_sha = ${input.newHeadSha},
        body = ${input.newBody ?? null},
        github_pr_number = ${input.prNumber},
        pr_url = ${input.prUrl}
      WHERE
        run_id = ${input.runId}
        AND repository_id = ${input.repositoryId}
        AND base_sha = ${input.baseSha}
        AND (pr_publications.github_pr_number IS NULL OR pr_publications.github_pr_number = ${input.prNumber})
      RETURNING id;
    `)

    const rows = (result as { rows?: Array<{ id: string }> }).rows ?? []
    if (rows.length !== 1) {
      throw new CandidateReplacementError(
        `Candidate replacement failed for run ${input.runId}: publication record not found, repository/base mismatch, or conflicting github_pr_number`,
      )
    }

    // 8. Audit event
    await tx.insert(auditEvents).values({
      runId: input.runId,
      eventType: 'run.head_sha_updated',
      payload: {
        newHeadSha: input.newHeadSha,
        newCandidateHash: input.newCandidateHash,
        prNumber: input.prNumber,
        newVersion,
      },
    })

    const updatedRow = rows[0]
    if (!updatedRow) {
      throw new CandidateReplacementError(
        `Candidate replacement failed for run ${input.runId}: publication record not returned`,
      )
    }

    return { id: updatedRow.id }
  })
}

/** False when the run was stopped, which nothing the worker finishes later may undo. */
async function setStatus(
  db: Pick<Db, 'update'>,
  runId: string,
  status: 'running' | FinishedStatus,
): Promise<boolean> {
  const rows = await db
    .update(runs)
    .set({
      status,
      ...(status !== 'running'
        ? { leaseOwner: null, leaseToken: null, leasedUntil: null, heartbeatAt: null }
        : {}),
      updatedAt: new Date(),
      version: sql`${runs.version} + 1`,
    })
    // A stopped run stays stopped. A merged one (the webhook may win the race) is not
    // turned into a failure by the worker's late result, only re-confirmed as succeeded.
    .where(
      and(
        eq(runs.id, runId),
        ne(runs.status, 'aborted'),
        status === 'succeeded' ? undefined : ne(runs.status, 'succeeded'),
      ),
    )
    .returning({ id: runs.id })
  return rows.length === 1
}

export function createWorkerDb(url: string, maxConnections?: number) {
  return createDb(url, maxConnections ? { maxConnections } : {})
}

// ---------------------------------------------------------------------------
// HITL merge worker helpers
// ---------------------------------------------------------------------------

/** Everything the hitl_merge job needs, resolved atomically before GitHub calls. */
export type HitlMergeInput = {
  runId: string
  owner: string
  name: string
  installationId: string
  prNumber: number
  /** The branch the worker pushed. Passed to mergePullRequest as headRef. */
  headRef: string
  /** The commit SHA that passed the sandbox. Pinned to prevent merging an untested tip. */
  headSha: string
  candidateHash: string
  baseSha: string
}

/**
 * Atomically claims a run for merging by transitioning `awaiting_hitl` → `publishing`.
 * Verifies the active approval's runVersion matches the run's current version, that
 * candidateHash/baseSha agree between the approval and the PR publication, and that the
 * most-recent sandbox verdict for the approved candidate is 'pass'. Returns null if any
 * check fails — the caller exits cleanly without a retry (fail-closed, no merge).
 */
export async function claimForMerge(db: Db, runId: string): Promise<HitlMergeInput | null> {
  return db.transaction(async (tx) => {
    // Acquire a row-level lock on the run before reading it. This serializes
    // concurrent claimForMerge and hitlDecision (which also uses FOR UPDATE),
    // ensuring request_changes cannot invalidate an approval between our read
    // and the CAS UPDATE below.
    await tx.execute(sql`SELECT id FROM runs WHERE id = ${runId} FOR UPDATE`)

    // Load the run with the repository/installation it needs for GitHub calls.
    const runRows = await tx
      .select({
        status: runs.status,
        version: runs.version,
        repositoryId: runs.repositoryId,
        owner: repositories.owner,
        name: repositories.name,
        installationId: githubInstallations.githubInstallationId,
      })
      .from(runs)
      .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
      .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
      .where(eq(runs.id, runId))
      .limit(1)
    const run = runRows[0]
    if (!run || run.status !== 'awaiting_hitl') return null

    // Verify an active approval exists and its runVersion matches — a stale
    // approval from before a request_changes must not trigger a merge.
    const appRows = await tx
      .select({
        runVersion: approvals.runVersion,
        candidateHash: approvals.candidateHash,
        baseSha: approvals.baseSha,
      })
      .from(approvals)
      .where(and(eq(approvals.runId, runId), eq(approvals.status, 'active')))
      .limit(1)
    const approval = appRows[0]
    if (!approval || approval.runVersion !== run.version) return null

    // headSha is required to pin the merge to the tested commit.
    // A null headSha means the PR was opened before headSha recording existed.
    const pubRows = await tx
      .select({
        prNumber: prPublications.githubPrNumber,
        headSha: prPublications.headSha,
        candidateHash: prPublications.candidateHash,
        baseSha: prPublications.baseSha,
        repositoryId: prPublications.repositoryId,
      })
      .from(prPublications)
      .where(eq(prPublications.runId, runId))
      .limit(1)
    const pub = pubRows[0]
    if (!pub || !pub.headSha) return null

    // Safety: the pr_publication must belong to the same repository as the run.
    // The UNIQUE(runId) constraint on pr_publications makes this practically
    // impossible to trigger, but we enforce it explicitly here as defence-in-depth.
    if (pub.repositoryId !== run.repositoryId) return null

    // Safety: the approval must have been created against the same candidate
    // and base SHA as the published PR. A mismatch means the approval is stale
    // relative to a re-publication (which the UNIQUE(runId) constraint prevents,
    // but this guard is a belt-and-suspenders defence).
    if (approval.candidateHash !== pub.candidateHash || approval.baseSha !== pub.baseSha) {
      return null
    }

    // Safety: verify the latest sandbox verdict for the approved candidateHash
    // is 'pass'. This replicates the check SecureGitClient.assertSandboxPassed
    // performs during the original graph run, which no longer applies here because
    // the worktree is gone. Fail closed: no pass verdict → no merge.
    const sandboxRows = await tx
      .select({ verdict: sandboxResults.verdict })
      .from(sandboxResults)
      .where(
        and(
          eq(sandboxResults.runId, runId),
          eq(sandboxResults.candidateHash, approval.candidateHash),
        ),
      )
      .orderBy(desc(sandboxResults.startedAt), desc(sandboxResults.attemptNumber))
      .limit(1)
    const latestVerdict = sandboxRows[0]?.verdict
    if (latestVerdict !== 'pass') return null

    // CAS: awaiting_hitl → publishing. If another concurrent worker or API call
    // transitioned the run first, the update affects 0 rows and we exit cleanly.
    // The version is NOT incremented here: claim/revert are internal lock mechanics,
    // not user-visible semantic transitions. This keeps approval.runVersion aligned
    // with runs.version across claim → transient-failure → revert → retry cycles.
    const claimed = await tx
      .update(runs)
      .set({ status: 'publishing', updatedAt: new Date() })
      .where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_hitl')))
      .returning({ id: runs.id })
    if (claimed.length !== 1) return null

    return {
      runId,
      owner: run.owner,
      name: run.name,
      installationId: String(run.installationId),
      prNumber: pub.prNumber,
      headRef: `adamant/${runId}`,
      headSha: pub.headSha,
      candidateHash: approval.candidateHash,
      baseSha: approval.baseSha,
    }
  })
}

/**
 * Settles a successfully merged run: `publishing` → `succeeded` and soft-invalidates
 * the approval. Called after the GitHub merge succeeds (or is confirmed already merged).
 *
 * Guards against double-settlement: if the UPDATE affects 0 rows (run already
 * moved on), neither the approval invalidation nor the audit event are written.
 */
export async function settleHitlMerge(db: Db, runId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(runs)
      .set({ status: 'succeeded', updatedAt: new Date(), version: sql`${runs.version} + 1` })
      .where(and(eq(runs.id, runId), eq(runs.status, 'publishing')))
      .returning({ id: runs.id })

    // Only continue if the status transition actually happened — a second
    // concurrent settle (or a retry after a crash mid-settlement) must not
    // double-insert the audit event or touch an already-invalidated approval.
    if (updated.length !== 1) return

    // Soft-invalidate so the approvals row is kept as an audit artifact.
    await tx
      .update(approvals)
      .set({ status: 'invalidated', invalidatedAt: new Date(), invalidatedReason: null })
      .where(and(eq(approvals.runId, runId), eq(approvals.status, 'active')))
    await tx
      .insert(auditEvents)
      .values({ runId, eventType: 'run.succeeded', payload: { via: 'hitl_merge' } })
  })
}

/**
 * Reverts `publishing` → `awaiting_hitl` after a transient merge failure. Leaves the
 * active approval intact so the job can be retried by graphile-worker's backoff.
 */
/**
 * How long a `publishing` claim may stand before the sweep treats the worker as
 * gone. A merge is one GitHub call. Ten minutes is longer than that call and
 * shorter than leaving the run answering 409 until someone edits the database.
 */
export const PUBLISHING_CLAIM_MAX_MS = 10 * 60 * 1000

/** Runs whose merge claim is old enough that no live attempt should still hold it. */
export async function stuckPublishingRunIds(db: Db, now: Date): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PUBLISHING_CLAIM_MAX_MS)
  const rows = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.status, 'publishing'), lt(runs.updatedAt, cutoff)))
  return rows.map((row) => row.id)
}

export async function revertClaim(db: Db, runId: string): Promise<void> {
  // Version is NOT incremented: revert is the rollback half of the internal
  // claim lock. After revert, runs.version equals what it was before claim,
  // so approval.runVersion still matches and the job can be retried safely.
  await db
    .update(runs)
    .set({ status: 'awaiting_hitl', updatedAt: new Date() })
    .where(and(eq(runs.id, runId), eq(runs.status, 'publishing')))
}

/**
 * Crash-recovery path: loads the merge input for a run that is already in
 * `publishing` (from a previous worker invocation that died before settling).
 * Returns null if the run is not in `publishing` or lacks the required data.
 *
 * Unlike `claimForMerge` this does NOT perform the CAS transition — the run is
 * already in `publishing`. All pre-flight safety checks (approval validity,
 * sandbox verdict, candidate hash) were already enforced when the original
 * claim succeeded; we simply reload the data so the caller can proceed to the
 * PR-state check and settle.
 */
export async function recoverPublishingRun(db: Db, runId: string): Promise<HitlMergeInput | null> {
  const runRows = await db
    .select({
      status: runs.status,
      repositoryId: runs.repositoryId,
      owner: repositories.owner,
      name: repositories.name,
      installationId: githubInstallations.githubInstallationId,
    })
    .from(runs)
    .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
    .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
    .where(and(eq(runs.id, runId), eq(runs.status, 'publishing')))
    .limit(1)
  const run = runRows[0]
  if (!run) return null

  const appRows = await db
    .select({
      candidateHash: approvals.candidateHash,
      baseSha: approvals.baseSha,
    })
    .from(approvals)
    // An invalidated approval means request_changes raced the original claim —
    // in that case we cannot safely determine what to merge; bail out.
    .where(and(eq(approvals.runId, runId), eq(approvals.status, 'active')))
    .limit(1)
  const approval = appRows[0]
  if (!approval) return null

  const pubRows = await db
    .select({
      prNumber: prPublications.githubPrNumber,
      headSha: prPublications.headSha,
      repositoryId: prPublications.repositoryId,
    })
    .from(prPublications)
    .where(eq(prPublications.runId, runId))
    .limit(1)
  const pub = pubRows[0]
  if (!pub || !pub.headSha) return null

  if (pub.repositoryId !== run.repositoryId) return null

  return {
    runId,
    owner: run.owner,
    name: run.name,
    installationId: String(run.installationId),
    prNumber: pub.prNumber,
    headRef: `adamant/${runId}`,
    headSha: pub.headSha,
    candidateHash: approval.candidateHash,
    baseSha: approval.baseSha,
  }
}
