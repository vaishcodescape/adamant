import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import {
  githubInstallations,
  repositories,
  runs,
  userIdentities,
  type Db,
} from '../../db/client.ts'
import { z } from 'zod'
import { type ActivityEvent } from './activityService.ts'

/** Trust the signed-in user's GitHub identity and GitHub's installation metadata. */
export function accessibleRepositories(db: Db, userId: string) {
  return db
    .select({ id: repositories.id })
    .from(repositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
    .innerJoin(
      userIdentities,
      and(
        eq(userIdentities.userId, userId),
        eq(userIdentities.provider, 'github'),
        or(
          eq(
            userIdentities.providerUserId,
            sql<string>`${githubInstallations.accountGithubId}::text`,
          ),
          eq(
            userIdentities.providerUserId,
            sql<string>`${githubInstallations.installedByGithubId}::text`,
          ),
        ),
      ),
    )
    .where(isNull(githubInstallations.suspendedAt))
}

/**
 * Repository-scoped run visibility aligned with `authorizeRunControl` and `mayDecideHitl`:
 * a user with non-suspended installation owner/installer access to `runs.repositoryId`
 * can inspect runs on that repository (including runs created by co-maintainers or webhooks),
 * while revoked or unrelated users are excluded even if `runs.createdByUserId = userId`.
 */
export function visibleRun(db: Db, userId: string) {
  return inArray(runs.repositoryId, accessibleRepositories(db, userId))
}

export async function visibleActivity(db: Db, userId: string, events: ActivityEvent[]) {
  const uuid = z.uuid()
  const ids = (key: 'runId' | 'repositoryId') => [
    ...new Set(
      events.flatMap((event) => {
        const id = uuid.safeParse(event.payload[key])
        return id.success ? [id.data] : []
      }),
    ),
  ]
  const runIds = ids('runId')
  const repositoryIds = ids('repositoryId')
  const [allowedRuns, allowedRepositories] = await Promise.all([
    runIds.length === 0
      ? []
      : db
          .select({ id: runs.id })
          .from(runs)
          .where(and(inArray(runs.id, runIds), visibleRun(db, userId))),
    repositoryIds.length === 0
      ? []
      : db
          .select({ id: repositories.id })
          .from(repositories)
          .where(
            and(
              inArray(repositories.id, repositoryIds),
              inArray(repositories.id, accessibleRepositories(db, userId)),
            ),
          ),
  ])
  const runsById = new Set(allowedRuns.map(({ id }) => id))
  const reposById = new Set(allowedRepositories.map(({ id }) => id))
  return events.filter(({ payload }) =>
    typeof payload.runId === 'string'
      ? runsById.has(payload.runId)
      : typeof payload.repositoryId === 'string' && reposById.has(payload.repositoryId),
  )
}
