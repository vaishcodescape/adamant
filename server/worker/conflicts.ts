import { createHash, randomUUID } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import {
  ConflictRepairSchema,
  type ConflictRefusalReason,
  type ConflictRepair,
} from '@adamant/contract'
import { z } from 'zod'
import { conflictResolutions, githubInstallations, repositories, type Db } from '../db/client.ts'
import { explainQueueRefusal } from '../api/services/queueRefusal.ts'
import { createPostgresWebhookStore } from '../api/services/webhookStore.ts'
import { type GitHubClient } from './github.ts'

export type ConflictRequestGitHub = Required<
  Pick<GitHubClient, 'branchHead' | 'pullRequestForConflict' | 'compareCommits'>
>

/** A request the worker has not answered yet, with where its repository lives on GitHub. */
export interface PendingConflictRequest {
  readonly id: string
  readonly repositoryId: string
  readonly requestedByUserId: string | null
  readonly prNumber: number | null
  readonly sourceBranch: string | null
  readonly targetBranch: string | null
  readonly installationId: string
  readonly owner: string
  readonly name: string
}

/** What GitHub was found to say, kept on a refused request so the app can show it. */
type Known = Partial<
  Pick<ConflictRepair, 'sourceBranch' | 'sourceSha' | 'targetBranch' | 'targetSha'>
>

export type ConflictRequestOutcome =
  | { readonly status: 'queued'; readonly runId: string }
  | { readonly status: 'refused'; readonly reason: ConflictRefusalReason }

export interface ConflictRequestStore {
  /** Null once the request was answered, so a repeated job does nothing. */
  load(requestId: string): Promise<PendingConflictRequest | null>
  /** Queues the conflict heal and records the outcome on the request, together. */
  queue(
    request: PendingConflictRequest,
    repair: ConflictRepair,
    idempotencyKey: string,
  ): Promise<ConflictRequestOutcome>
  refuse(requestId: string, reason: ConflictRefusalReason, known?: Known): Promise<void>
}

type Resolved =
  | { readonly repair: ConflictRepair }
  | { readonly reason: ConflictRefusalReason; readonly known?: Known }

/**
 * The same key the sync uses for a pull request at these heads, so a click and the sync never
 * heal one conflict twice. Branch names can be long, so a branch pair is keyed by their hash.
 */
export function conflictIdempotencyKey(repair: ConflictRepair): string {
  if (repair.prNumber !== undefined) {
    return `conflict:${String(repair.prNumber)}:${repair.sourceSha}:${repair.targetSha}`
  }
  const branches = createHash('sha256')
    .update(`${repair.sourceBranch}\0${repair.targetBranch}`)
    .digest('hex')
    .slice(0, 16)
  return `conflict:branches:${branches}:${repair.sourceSha}:${repair.targetSha}`
}

const ownHealBranch = (name: string) => name.startsWith('adamant/')

async function readPullRequest(
  github: ConflictRequestGitHub,
  request: PendingConflictRequest,
  prNumber: number,
): Promise<Resolved> {
  const pr = await github.pullRequestForConflict({
    installationId: request.installationId,
    owner: request.owner,
    name: request.name,
    prNumber,
  })
  if (!pr) return { reason: 'not_found' }
  const known: Known = {
    sourceBranch: pr.headRefName,
    sourceSha: pr.headRefOid,
    targetBranch: pr.baseRefName,
    targetSha: pr.baseRefOid,
  }
  if (pr.state !== 'OPEN') return { reason: 'not_open', known }
  if (pr.isCrossRepository) return { reason: 'cross_repository', known }
  if (ownHealBranch(pr.headRefName) || ownHealBranch(pr.baseRefName)) {
    return { reason: 'unsupported', known }
  }
  if (pr.mergeable === 'MERGEABLE') return { reason: 'no_conflict', known }
  if (pr.mergeable !== 'CONFLICTING') return { reason: 'checking', known }
  const repair = ConflictRepairSchema.safeParse({ prNumber, ...known })
  return repair.success ? { repair: repair.data } : { reason: 'not_found', known }
}

async function readBranches(
  github: ConflictRequestGitHub,
  request: PendingConflictRequest,
  sourceBranch: string,
  targetBranch: string,
): Promise<Resolved> {
  const where = { installationId: request.installationId, owner: request.owner, name: request.name }
  const [sourceSha, targetSha] = await Promise.all([
    github.branchHead({ ...where, branch: sourceBranch }),
    github.branchHead({ ...where, branch: targetBranch }),
  ])
  const known: Known = {
    sourceBranch,
    targetBranch,
    ...(sourceSha ? { sourceSha } : {}),
    ...(targetSha ? { targetSha } : {}),
  }
  if (!sourceSha || !targetSha) return { reason: 'not_found', known }
  // When one branch already contains the other, merging is a no-op or a fast-forward: nothing
  // can conflict. Whether two diverged branches conflict is settled by the heal's own merge.
  const { aheadBy, behindBy } = await github.compareCommits({
    ...where,
    base: sourceSha,
    head: targetSha,
  })
  if (aheadBy === 0 || behindBy === 0) return { reason: 'no_conflict', known }
  const repair = ConflictRepairSchema.safeParse({
    sourceBranch,
    sourceSha,
    targetBranch,
    targetSha,
  })
  return repair.success ? { repair: repair.data } : { reason: 'not_found', known }
}

/**
 * The `conflict_request` job: reads the pull request or branches on GitHub, then queues the
 * conflict heal or records why it could not. A failure to reach GitHub is recorded as
 * `unavailable` rather than retried, so the request never sits at "requested"; asking again works.
 */
export async function conflictRequestStep(
  payload: unknown,
  deps: {
    store: ConflictRequestStore
    github: ConflictRequestGitHub | null
    logger?: { error(message: string, meta?: Record<string, unknown>): void }
  },
): Promise<ConflictRequestOutcome | null> {
  const { requestId } = z.object({ requestId: z.uuid() }).parse(payload)
  const request = await deps.store.load(requestId)
  if (!request) return null

  const refuse = async (reason: ConflictRefusalReason, known?: Known) => {
    await deps.store.refuse(request.id, reason, known)
    return { status: 'refused', reason } as const
  }
  if (!deps.github) return refuse('unavailable')

  let resolved: Resolved
  try {
    if (request.prNumber !== null) {
      resolved = await readPullRequest(deps.github, request, request.prNumber)
    } else if (request.sourceBranch !== null && request.targetBranch !== null) {
      resolved = await readBranches(
        deps.github,
        request,
        request.sourceBranch,
        request.targetBranch,
      )
    } else {
      resolved = { reason: 'not_found' }
    }
  } catch (error) {
    deps.logger?.error('conflict request could not read GitHub', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    })
    return refuse('unavailable')
  }

  if ('reason' in resolved) return refuse(resolved.reason, resolved.known)
  try {
    return await deps.store.queue(request, resolved.repair, conflictIdempotencyKey(resolved.repair))
  } catch (error) {
    // The job is not retried, so a failed queue must still answer the request.
    deps.logger?.error('conflict request could not be queued', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    })
    return refuse('unavailable')
  }
}

function knownColumns(known: Known = {}) {
  return {
    ...(known.sourceBranch === undefined ? {} : { sourceBranch: known.sourceBranch }),
    ...(known.targetBranch === undefined ? {} : { targetBranch: known.targetBranch }),
    ...(known.sourceSha === undefined ? {} : { sourceSha: known.sourceSha }),
    ...(known.targetSha === undefined ? {} : { targetSha: known.targetSha }),
  }
}

export function createPostgresConflictRequestStore(db: Db): ConflictRequestStore {
  /** Only a request still waiting is answered; a late duplicate job changes nothing. */
  const refuse: ConflictRequestStore['refuse'] = async (requestId, reason, known) => {
    await db
      .update(conflictResolutions)
      .set({ status: 'refused', reason, ...knownColumns(known), updatedAt: new Date() })
      .where(
        and(eq(conflictResolutions.id, requestId), eq(conflictResolutions.status, 'requested')),
      )
  }

  return {
    async load(requestId) {
      const [row] = await db
        .select({
          id: conflictResolutions.id,
          repositoryId: conflictResolutions.repositoryId,
          requestedByUserId: conflictResolutions.requestedByUserId,
          prNumber: conflictResolutions.prNumber,
          sourceBranch: conflictResolutions.sourceBranch,
          targetBranch: conflictResolutions.targetBranch,
          installationId: githubInstallations.githubInstallationId,
          owner: repositories.owner,
          name: repositories.name,
        })
        .from(conflictResolutions)
        .innerJoin(repositories, eq(repositories.id, conflictResolutions.repositoryId))
        .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
        .where(
          and(
            eq(conflictResolutions.id, requestId),
            eq(conflictResolutions.status, 'requested'),
            // A suspended installation cannot mint a token; it is answered as unavailable below.
            isNull(githubInstallations.suspendedAt),
          ),
        )
        .limit(1)
      if (row) return { ...row, installationId: String(row.installationId) }

      // Still requested but suspended: say so instead of leaving it waiting.
      const [suspended] = await db
        .select({ id: conflictResolutions.id })
        .from(conflictResolutions)
        .where(
          and(eq(conflictResolutions.id, requestId), eq(conflictResolutions.status, 'requested')),
        )
        .limit(1)
      if (suspended) await refuse(requestId, 'unavailable')
      return null
    },

    async queue(request, repair, idempotencyKey) {
      return db.transaction(async (tx) => {
        const store = createPostgresWebhookStore(tx as unknown as Db)
        const queued = await store.createQueuedRun({
          runId: randomUUID(),
          repositoryId: request.repositoryId,
          sourceSha: repair.sourceSha,
          idempotencyKey,
          conflictRepair: repair,
        })
        const record = (columns: Partial<typeof conflictResolutions.$inferInsert>) =>
          tx
            .update(conflictResolutions)
            .set({ ...knownColumns(repair), ...columns, updatedAt: new Date() })
            .where(eq(conflictResolutions.id, request.id))

        if (queued) {
          await store.recordAudit(queued, 'run.queued', {
            via: 'conflict-request',
            requestId: request.id,
            requestedBy: request.requestedByUserId,
            conflictRepair: repair,
            repository: `${request.owner}/${request.name}`,
          })
          await record({ status: 'queued', runId: queued })
          return { status: 'queued', runId: queued } as const
        }

        const refusal = await explainQueueRefusal(tx, request.repositoryId, idempotencyKey)
        if (refusal.kind === 'existing') {
          // These heads already have their heal (the sync's, or an earlier click): point at it.
          await record({ status: 'queued', runId: refusal.runId })
          return { status: 'queued', runId: refusal.runId } as const
        }
        await record({ status: 'refused', reason: refusal.kind })
        return { status: 'refused', reason: refusal.kind } as const
      })
    },

    refuse,
  }
}

/** The client's conflict reads when it has them; null leaves every request refused as unavailable. */
export function conflictGitHubOf(github: GitHubClient | null): ConflictRequestGitHub | null {
  if (!github?.pullRequestForConflict || !github.compareCommits) return null
  const { pullRequestForConflict, compareCommits } = github
  return {
    branchHead: (input) => github.branchHead(input),
    pullRequestForConflict: (input) => pullRequestForConflict(input),
    compareCommits: (input) => compareCommits(input),
  }
}
