import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import {
  GithubInstallationStatusSchema,
  GithubRepositorySchema,
  type GithubInstallationStatus,
  type GithubRepository,
} from '@adamant/contract'
import { githubInstallations, repositories, type Db } from '../../db/client.ts'
import { canSeeRepository } from './repositoryAccess.ts'

/** Removed from the App, or its installation suspended or uninstalled: not offered to anyone. */
const stillInstalled = and(isNull(repositories.removedAt), isNull(githubInstallations.suspendedAt))

/**
 * Exact `owner` and `name`. Equality, not LIKE, so `_` and `%` are never
 * wildcards, and the row's installation id stays in Postgres. Owner+name is
 * not unique across a rename, so the newest webhook write wins.
 */
export async function findInstalledRepository(
  db: Db,
  userId: string,
  owner: string,
  name: string,
): Promise<GithubInstallationStatus | null> {
  const rows = await db
    .select({
      owner: repositories.owner,
      name: repositories.name,
      defaultBranch: repositories.defaultBranch,
    })
    .from(repositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
    .where(
      and(
        eq(repositories.owner, owner),
        eq(repositories.name, name),
        stillInstalled,
        canSeeRepository(userId, repositories.id),
      ),
    )
    .orderBy(desc(repositories.updatedAt))
    .limit(1)

  const row = rows[0]
  if (!row) return null
  const parsed = GithubInstallationStatusSchema.safeParse(row)
  return parsed.success ? parsed.data : null
}

/**
 * Repositories the App is on that this user has access to. No GitHub call and
 * no user token: this reads the list saved at sign-in.
 */
export async function listInstalledRepositories(
  db: Db,
  userId: string,
): Promise<GithubRepository[]> {
  const rows = await db
    .select({
      id: repositories.id,
      owner: repositories.owner,
      name: repositories.name,
      defaultBranch: repositories.defaultBranch,
    })
    .from(repositories)
    .innerJoin(githubInstallations, eq(githubInstallations.id, repositories.installationId))
    .where(and(stillInstalled, canSeeRepository(userId, repositories.id)))
    .orderBy(asc(repositories.owner), asc(repositories.name), desc(repositories.updatedAt))

  const listed: GithubRepository[] = []
  for (const row of rows) {
    const parsed = GithubRepositorySchema.safeParse(row)
    if (parsed.success) listed.push(parsed.data)
  }
  return listed
}
