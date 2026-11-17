import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import {
  GithubInstallationStatusSchema,
  GithubRepositorySchema,
  type GithubInstallationStatus,
  type GithubRepository,
} from '@adamant/contract'
import { repositories, type Db } from '../../db/client.ts'
import { accessibleRepositories } from './repositoryAccess.ts'

/**
 * Exact `owner` and `name`. Equality, not LIKE, so `_` and `%` are never
 * wildcards, and the row's installation id stays in Postgres. Owner+name is
 * not unique across a rename, so the newest webhook write wins.
 */
export async function findInstalledRepository(
  db: Db,
  owner: string,
  name: string,
  userId: string,
): Promise<GithubInstallationStatus | null> {
  const rows = await db
    .select({
      owner: repositories.owner,
      name: repositories.name,
      defaultBranch: repositories.defaultBranch,
    })
    .from(repositories)
    .where(
      and(
        eq(repositories.owner, owner),
        eq(repositories.name, name),
        inArray(repositories.id, accessibleRepositories(db, userId)),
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
 * Repositories installed for the GitHub identity attached to this session.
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
    .where(inArray(repositories.id, accessibleRepositories(db, userId)))
    .orderBy(asc(repositories.owner), asc(repositories.name), desc(repositories.updatedAt))

  const listed: GithubRepository[] = []
  for (const row of rows) {
    const parsed = GithubRepositorySchema.safeParse(row)
    if (parsed.success) listed.push(parsed.data)
  }
  return listed
}
