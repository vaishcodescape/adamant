import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm'
import {
  CONFLICT_REFUSAL_MESSAGES,
  ConflictRefusalReasonSchema,
  ConflictResolutionStatusSchema,
  RunStatusSchema,
  type ConflictResolution,
  type ConflictSettings,
  type ResolveConflictRequest,
} from '@adamant/contract'
import {
  conflictResolutions,
  prPublications,
  repositories,
  repositoryHealSettings,
  runs,
  type Db,
} from '../../db/client.ts'
import { enqueueConflictRequest } from './jobs.ts'
import { accessibleRepositories } from './repositoryAccess.ts'

/** How many requests GET /repositories/:id/conflicts returns, newest first. */
export const CONFLICT_LIST_LIMIT = 50

/**
 * A request the worker has not answered within this long is not "already pending": its job was
 * lost (a worker restart mid-read, say), and a new click should be able to try again.
 */
export const PENDING_REQUEST_WINDOW_MS = 10 * 60 * 1000

export interface ConflictStore {
  /** Whether this user may see and change the repository: same scope as every repository route. */
  canAccess(userId: string, repositoryId: string): Promise<boolean>
  list(repositoryId: string): Promise<ConflictResolution[]>
  /** A request for the same pull request or branches still waiting on the worker. */
  pending(repositoryId: string, target: ResolveConflictRequest): Promise<ConflictResolution | null>
  /** Records the request and queues the worker's job in one transaction. */
  request(input: {
    repositoryId: string
    userId: string
    target: ResolveConflictRequest
  }): Promise<ConflictResolution>
  settings(repositoryId: string): Promise<ConflictSettings>
  setSettings(repositoryId: string, settings: ConflictSettings): Promise<void>
}

type Row = typeof conflictResolutions.$inferSelect

function toResolution(
  row: Row,
  run: { status: string; prNumber: number | null; prUrl: string | null } | null,
  now: Date,
): ConflictResolution {
  // A request the worker never answered (its job was lost) reads as refused, not as a spinner
  // that never ends.
  const lost =
    row.status === 'requested' &&
    now.getTime() - row.createdAt.getTime() > PENDING_REQUEST_WINDOW_MS
  const reason = lost
    ? 'unavailable'
    : row.reason === null
      ? null
      : ConflictRefusalReasonSchema.parse(row.reason)
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    trigger: row.trigger === 'automatic' ? 'automatic' : 'manual',
    status: lost ? 'refused' : ConflictResolutionStatusSchema.parse(row.status),
    prNumber: row.prNumber,
    sourceBranch: row.sourceBranch,
    targetBranch: row.targetBranch,
    sourceSha: row.sourceSha,
    targetSha: row.targetSha,
    reason,
    message: reason === null ? null : CONFLICT_REFUSAL_MESSAGES[reason],
    run:
      row.runId === null || run === null
        ? null
        : {
            id: row.runId,
            status: RunStatusSchema.parse(run.status),
            prNumber: run.prNumber,
            prUrl: run.prUrl,
          },
    requestedAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function sameTarget(target: ResolveConflictRequest) {
  return 'prNumber' in target
    ? eq(conflictResolutions.prNumber, target.prNumber)
    : and(
        isNull(conflictResolutions.prNumber),
        eq(conflictResolutions.sourceBranch, target.sourceBranch),
        eq(conflictResolutions.targetBranch, target.targetBranch),
      )
}

export function createPostgresConflictStore(
  db: Db,
  now: () => Date = () => new Date(),
): ConflictStore {
  return {
    async canAccess(userId, repositoryId) {
      const [row] = await db
        .select({ id: repositories.id })
        .from(repositories)
        .where(
          and(
            eq(repositories.id, repositoryId),
            inArray(repositories.id, accessibleRepositories(db, userId)),
          ),
        )
        .limit(1)
      return row !== undefined
    },

    async list(repositoryId) {
      const rows = await db
        .select({
          resolution: conflictResolutions,
          runStatus: runs.status,
          prNumber: prPublications.githubPrNumber,
          prUrl: prPublications.prUrl,
        })
        .from(conflictResolutions)
        .leftJoin(runs, eq(runs.id, conflictResolutions.runId))
        .leftJoin(prPublications, eq(prPublications.runId, conflictResolutions.runId))
        .where(eq(conflictResolutions.repositoryId, repositoryId))
        .orderBy(desc(conflictResolutions.createdAt))
        .limit(CONFLICT_LIST_LIMIT)
      const at = now()
      return rows.map((row) =>
        toResolution(
          row.resolution,
          row.runStatus === null
            ? null
            : { status: row.runStatus, prNumber: row.prNumber, prUrl: row.prUrl },
          at,
        ),
      )
    },

    async pending(repositoryId, target) {
      const [row] = await db
        .select()
        .from(conflictResolutions)
        .where(
          and(
            eq(conflictResolutions.repositoryId, repositoryId),
            eq(conflictResolutions.status, 'requested'),
            gt(
              conflictResolutions.createdAt,
              new Date(now().getTime() - PENDING_REQUEST_WINDOW_MS),
            ),
            sameTarget(target),
          ),
        )
        .orderBy(desc(conflictResolutions.createdAt))
        .limit(1)
      return row ? toResolution(row, null, now()) : null
    },

    async request({ repositoryId, userId, target }) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(conflictResolutions)
          .values({
            repositoryId,
            trigger: 'manual',
            requestedByUserId: userId,
            ...('prNumber' in target
              ? { prNumber: target.prNumber }
              : { sourceBranch: target.sourceBranch, targetBranch: target.targetBranch }),
          })
          .returning()
        if (!row) throw new Error('The conflict request was not recorded')
        await enqueueConflictRequest(tx, row.id)
        return toResolution(row, null, now())
      })
    },

    async settings(repositoryId) {
      const [row] = await db
        .select({ resolveConflicts: repositoryHealSettings.resolveConflicts })
        .from(repositoryHealSettings)
        .where(eq(repositoryHealSettings.repositoryId, repositoryId))
        .limit(1)
      // A repository with no settings row has the column's default.
      return { autoResolve: row?.resolveConflicts ?? true }
    },

    async setSettings(repositoryId, settings) {
      await db
        .insert(repositoryHealSettings)
        .values({ repositoryId, resolveConflicts: settings.autoResolve })
        .onConflictDoUpdate({
          target: repositoryHealSettings.repositoryId,
          set: { resolveConflicts: settings.autoResolve, updatedAt: now() },
        })
    },
  }
}
