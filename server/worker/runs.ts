import { type ConflictRepair } from '@adamant/contract'
import { and, desc, eq, lt, ne, or, sql } from 'drizzle-orm'
import { redactText } from '../agent/recorder.ts'
import {
  auditEvents,
  createDb,
  githubInstallations,
  patchAttempts,
  repositories,
  runs,
  userIdentities,
  users,
  type Db,
} from '../db/client.ts'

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
  conflictRepair?: ConflictRepair
  /** The latest attempt an earlier pass of this run recorded: a resumed heal carries on from it. */
  previous?: { attemptNumber: number; patch: string | null; outcome: string; reason: string | null }
}

export type FinishedStatus = 'succeeded' | 'failed' | 'awaiting_hitl'

export type RunStore = {
  loadRun: (runId: string) => Promise<HealRun | null>
  markRunning: (runId: string, retry: boolean) => Promise<boolean>
  /** `reason` is why a run failed outside the graph, such as a missing key. */
  markFinished: (runId: string, status: FinishedStatus, reason?: string) => Promise<void>
  /** An attempt that threw and will be retried by the queue. The status does not change. */
  recordAttemptFailure: (runId: string, attempt: number, reason: string) => Promise<void>
  /**
   * Every provider the heal may use is at a limit: back to `queued` until `resumeAt`, when the
   * queue runs it again. False when the run was stopped meanwhile and must not be queued.
   */
  deferRun: (
    runId: string,
    deferral: { provider: string | null; resumeAt: Date; reason: string },
  ) => Promise<boolean>
  /**
   * Whether this run may merge its own PR. The terminal's approval mode decides: the
   * mode of whoever started the run with /trigger, else of the Adamant user signed in
   * with the GitHub account that owns the repository. With neither (an organization's
   * repository, or an owner who never signed in) it merges, as the product does.
   */
  autoMerge: (runId: string) => Promise<boolean>
  /** Stopped from the desktop app: the run publishes, pushes and merges nothing more. */
  isStopped: (runId: string) => Promise<boolean>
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
      .set({ status: 'failed', updatedAt: now, version: sql`${runs.version} + 1` })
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
    }
    return ended.length
  })
}

export function createRunStore(db: Db): RunStore {
  return {
    async loadRun(runId) {
      const rows = await db
        .select({
          runId: runs.id,
          baseSha: runs.sourceSha,
          repositoryId: runs.repositoryId,
          owner: repositories.owner,
          name: repositories.name,
          defaultBranch: repositories.defaultBranch,
          installationId: githubInstallations.githubInstallationId,
        })
        .from(runs)
        .innerJoin(repositories, eq(repositories.id, runs.repositoryId))
        .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
        .where(eq(runs.id, runId))
        .limit(1)

      const row = rows[0]
      if (!row) return null

      const [last] = await db
        .select({
          attemptNumber: patchAttempts.attemptNumber,
          patch: patchAttempts.patchDiff,
          outcome: patchAttempts.outcome,
          reason: patchAttempts.failureReason,
        })
        .from(patchAttempts)
        .where(eq(patchAttempts.runId, runId))
        .orderBy(desc(patchAttempts.attemptNumber))
        .limit(1)

      return {
        ...(last ? { previous: last } : {}),
        runId: row.runId,
        baseSha: row.baseSha,
        repositoryId: row.repositoryId,
        owner: row.owner,
        name: row.name,
        defaultBranch: row.defaultBranch,
        installationId: String(row.installationId),
      }
    },

    // Status changes are audited in the same transaction, so `adamant watch`
    // and `adamant run` show a run start and end even when the graph never
    // reaches a tool (a missing key, an unreachable installation).
    markRunning(runId, retry) {
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(runs)
          .set({ status: 'running', updatedAt: new Date(), version: sql`${runs.version} + 1` })
          .where(
            and(
              eq(runs.id, runId),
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

    async markFinished(runId, status, reason) {
      await db.transaction(async (tx) => {
        // A run stopped while the graph was working stays stopped; its late result is dropped.
        if (!(await setStatus(tx, runId, status))) return
        await tx.insert(auditEvents).values({
          runId,
          eventType: `run.${status}`,
          // Error text can quote a token; it is redacted like any audit payload.
          payload: reason ? { reason: redactText(reason).slice(0, MAX_REASON_LENGTH) } : {},
        })
      })
    },

    deferRun(runId, deferral) {
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(runs)
          .set({ status: 'queued', updatedAt: new Date(), version: sql`${runs.version} + 1` })
          .where(and(eq(runs.id, runId), eq(runs.status, 'running')))
          .returning({ id: runs.id })
        if (rows.length !== 1) return false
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

    async autoMerge(runId) {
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
      if (!owner) return true

      if (owner.createdBy) {
        const rows = await db
          .select({ autoMerge: users.autoMerge })
          .from(users)
          .where(eq(users.id, owner.createdBy))
          .limit(1)
        return rows[0]?.autoMerge ?? true
      }
      // A personal installation's account is a person who can sign in. An
      // organization never signs in, so its installer's setting is the one that
      // applies; without it, manual mode was ignored on every org repository.
      for (const githubId of [owner.accountGithubId, owner.installedByGithubId]) {
        if (githubId === null) continue
        const rows = await db
          .select({ autoMerge: users.autoMerge })
          .from(userIdentities)
          .innerJoin(users, eq(users.id, userIdentities.userId))
          .where(
            and(
              eq(userIdentities.provider, 'github'),
              eq(userIdentities.providerUserId, String(githubId)),
            ),
          )
          .limit(1)
        if (rows[0]) return rows[0].autoMerge
      }
      return true
    },
  }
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
