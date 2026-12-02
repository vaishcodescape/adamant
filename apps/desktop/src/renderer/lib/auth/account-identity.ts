import { type ApiUser } from '@adamant/desktop-contract'

/**
 * A GitHub account draws its picture and its name. The address is stored for
 * linking accounts and is not drawn.
 */
export function showsAccountEmail(user: ApiUser): boolean {
  return !user.providers.includes('github')
}

/** The GitHub login this account must type to delete itself. */
export function accountGithubLogin(user: ApiUser): string | null {
  if (user.githubLogin && user.githubLogin.trim().length > 0) return user.githubLogin.trim()
  if (!user.username.startsWith('github_')) return null
  const login = user.username.slice('github_'.length).trim()
  return login.length > 0 ? login : null
}
