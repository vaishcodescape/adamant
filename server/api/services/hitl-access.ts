/**
 * Who may approve, request changes, or abort a run.
 *
 * Listing uses a wider rule: a webhook heal has no creator, and every session
 * can see it. That must not be permission to merge it. A decision is allowed
 * for the person who started the run, or for the GitHub account that owns the
 * installation or installed the App. Anything else, including a missing
 * creator on its own, is refused.
 */
export function mayDecideHitl(input: {
  readonly userId: string
  readonly createdByUserId: string | null
  readonly accountGithubId: number | null
  readonly installedByGithubId: number | null
  readonly githubUserIds: readonly string[]
}): boolean {
  if (input.createdByUserId !== null && input.createdByUserId === input.userId) return true
  const installationIds = new Set<string>()
  if (input.accountGithubId !== null) installationIds.add(String(input.accountGithubId))
  if (input.installedByGithubId !== null) installationIds.add(String(input.installedByGithubId))
  if (installationIds.size === 0) return false
  return input.githubUserIds.some((id) => installationIds.has(id))
}
