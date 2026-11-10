import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { z } from 'zod'
import {
  githubInstallations,
  repositories,
  runs,
  userRepositoryAccess,
  type Db,
} from '../../db/client.ts'
import { type ActivityEvent } from './activityService.ts'

/**
 * Who can see what. If you can open a repository on GitHub, you can see its runs
 * and activity. Anything not confirmed shows nothing: a user with no GitHub
 * identity, or whose list has expired, sees only runs they started themselves.
 */
const STILL_TRUSTED = sql.raw(`now() - interval '7 days'`)

/** The account the App is installed on, or whoever installed it within the trust window. */
const ownsInstallation = (userId: string, installation: string) => sql`exists (
  select 1 from user_identities u
  where u.user_id = ${userId}::uuid and u.provider = 'github' and (
    u.provider_user_id = ${sql.raw(installation)}.account_github_id::text
    or (u.provider_user_id = ${sql.raw(installation)}.installed_by_github_id::text
        and ${sql.raw(installation)}.created_at > ${STILL_TRUSTED})
  ))`

export function canSeeRepository(userId: string, repositoryId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from repositories r
    join github_installations i on i.id = r.installation_id
    where r.id = ${repositoryId} and (
      exists (
        select 1 from user_repository_access a
        where a.user_id = ${userId}::uuid
          and a.github_repo_id = r.github_repo_id
          and a.synced_at > ${STILL_TRUSTED}
      )
      or ${ownsInstallation(userId, 'i')}
    ))`
}

function canSeeInstallation(userId: string, installationId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from github_installations i
    where i.id = ${installationId} and (
      ${ownsInstallation(userId, 'i')}
      or exists (
        select 1 from user_repository_access a
        join repositories r on r.github_repo_id = a.github_repo_id
        where r.installation_id = i.id
          and a.user_id = ${userId}::uuid
          and a.synced_at > ${STILL_TRUSTED}
      )
    ))`
}

export function canSeeRun(userId: string): SQL | undefined {
  return or(eq(runs.createdByUserId, userId), canSeeRepository(userId, runs.repositoryId))
}

export type ActivityVisibility = (
  userId: string,
  events: readonly ActivityEvent[],
) => Promise<ActivityEvent[]>

const textIds = (events: readonly ActivityEvent[], key: string) => [
  ...new Set(
    events.flatMap((event) => {
      const value = event.payload[key]
      return typeof value === 'string' ? [value] : []
    }),
  ),
]

/**
 * Applied to every event a connection is sent, history and live alike. An event
 * tied to no run, repository or installation is shown to nobody.
 */
export function createActivityVisibility(db: Db): ActivityVisibility {
  return async (userId, events) => {
    const runIds = textIds(events, 'runId')
    const repositoryIds = textIds(events, 'repositoryId')
    const installationIds = textIds(events, 'installationId')
    const [visibleRuns, visibleRepositories, visibleInstallations] = await Promise.all([
      runIds.length === 0
        ? []
        : db
            .select({ id: runs.id })
            .from(runs)
            .where(and(inArray(runs.id, runIds), canSeeRun(userId))),
      repositoryIds.length === 0
        ? []
        : db
            .select({ id: repositories.id })
            .from(repositories)
            .where(
              and(
                inArray(repositories.id, repositoryIds),
                canSeeRepository(userId, repositories.id),
              ),
            ),
      installationIds.length === 0
        ? []
        : db
            .select({ id: githubInstallations.id })
            .from(githubInstallations)
            .where(
              and(
                inArray(githubInstallations.id, installationIds),
                canSeeInstallation(userId, githubInstallations.id),
              ),
            ),
    ])
    const allowed = {
      runId: new Set(visibleRuns.map((row) => row.id)),
      repositoryId: new Set(visibleRepositories.map((row) => row.id)),
      installationId: new Set(visibleInstallations.map((row) => row.id)),
    }
    return events.filter((event) => {
      for (const key of ['runId', 'repositoryId', 'installationId'] as const) {
        const value = event.payload[key]
        // The most specific id decides; a wider one must not let a hidden run through.
        if (typeof value === 'string') return allowed[key].has(value)
      }
      return false
    })
  }
}

/** Replaces the user's list in one step, so a reader sees the old list or the new one. */
export async function saveRepositoryAccess(
  db: Db,
  userId: string,
  githubRepoIds: readonly number[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(userRepositoryAccess).where(eq(userRepositoryAccess.userId, userId))
    if (githubRepoIds.length === 0) return
    await tx
      .insert(userRepositoryAccess)
      .values([...new Set(githubRepoIds)].map((githubRepoId) => ({ userId, githubRepoId })))
  })
}

const Installations = z.object({ installations: z.array(z.object({ id: z.number() })) })
const Repositories = z.object({ repositories: z.array(z.object({ id: z.number() })) })

const PAGE_SIZE = 100
const MAX_PAGES = 20
const REQUEST_TIMEOUT_MS = 10_000

/**
 * What GitHub says this person can access, through the token from sign-in. Only a
 * GitHub App's own user token can ask, so `GITHUB_OAUTH_CLIENT_ID` must be the
 * App's. Null when GitHub did not answer in full, which keeps any earlier list.
 */
export async function readGithubRepositoryAccess(
  fetchProvider: typeof globalThis.fetch,
  accessToken: string,
  baseUrl = 'https://api.github.com',
): Promise<number[] | null> {
  const page = async <T>(
    path: string,
    schema: z.ZodType<T>,
    read: (body: T) => { id: number }[],
  ): Promise<number[] | null> => {
    const ids: number[] = []
    for (let number = 1; number <= MAX_PAGES; number += 1) {
      const response = await fetchProvider(
        `${baseUrl}${path}?per_page=${PAGE_SIZE}&page=${number}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': 'Adamant',
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      )
      if (!response.ok) {
        if (response.status === 403 || response.status === 401) {
          console.error(
            'GitHub refused to list this user’s installations. GITHUB_OAUTH_CLIENT_ID must be the GitHub App’s client ID.',
          )
        }
        return null
      }
      const parsed = schema.safeParse(await response.json().catch(() => null))
      if (!parsed.success) return null
      const rows = read(parsed.data)
      ids.push(...rows.map((row) => row.id))
      if (rows.length < PAGE_SIZE) return ids
    }
    // More than the pages read: a partial list would wrongly hide the rest.
    return null
  }

  try {
    const installations = await page('/user/installations', Installations, (body) => {
      return body.installations
    })
    if (!installations) return null
    const repositoryIds: number[] = []
    for (const installation of installations) {
      const ids = await page(
        `/user/installations/${installation}/repositories`,
        Repositories,
        (body) => body.repositories,
      )
      if (!ids) return null
      repositoryIds.push(...ids)
    }
    return repositoryIds
  } catch {
    return null
  }
}
