/**
 * The user's GitHub repositories, as the terminal lists them: `gh` sees private and
 * organization repositories and keeps its token, and the public profile is the fallback.
 * Nothing here opens a URL or talks to the Adamant API.
 */

export interface ParsedGhRepo {
  id: string
  owner: string
  ownerId: string
  name: string
  private: boolean
  admin: boolean
}

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
const GITHUB_REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/
const DIGITS = /^\d{1,20}$/
const APP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Enough for the picker to filter. A user in many organizations can see more. */
export const MAX_ACCOUNT_REPOS = 500

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function digits(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && DIGITS.test(value)) return value
  return null
}

function login(value: unknown): string | null {
  return typeof value === 'string' && GITHUB_LOGIN.test(value) ? value : null
}

function repoName(value: unknown): string | null {
  if (typeof value !== 'string' || !GITHUB_REPO_NAME.test(value)) return null
  if (value.toLowerCase().endsWith('.git')) return null
  return value
}

/** One repository object from `gh` or from api.github.com, or null when it is not one. */
export function parseGhRepo(value: unknown): ParsedGhRepo | null {
  if (!isObject(value)) return null
  const id = digits(value.id)
  const name = repoName(value.name)
  const ownerValue = value.owner
  const owner = isObject(ownerValue) ? login(ownerValue.login) : login(value.owner)
  const ownerId = isObject(ownerValue) ? digits(ownerValue.id) : digits(value.owner_id)
  if (id === null || name === null || owner === null || ownerId === null) return null
  const permissions = isObject(value.permissions) ? value.permissions : null
  const admin =
    value.admin === true ||
    permissions?.admin === true ||
    (typeof value.viewerLogin === 'string' &&
      value.viewerLogin.toLowerCase() === owner.toLowerCase())
  return {
    id,
    owner,
    ownerId,
    name,
    private: value.private === true,
    admin,
  }
}

/** Newline-delimited JSON from `gh api --jq`, skipping a line that is not a repository. */
export function parseGhRepoLines(text: string): ParsedGhRepo[] {
  const repos: ParsedGhRepo[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    const repo = parseGhRepo(parsed)
    if (repo === null) continue
    repos.push(repo)
    if (repos.length >= MAX_ACCOUNT_REPOS) break
  }
  return repos
}

/**
 * GitHub's install page with the account and this repository already chosen.
 * The person still confirms on GitHub. Only digits and a single App slug are interpolated.
 */
export function installPermissionsUrl(
  slug: string,
  ownerId: string,
  repoId: string,
): string | null {
  if (!APP_SLUG.test(slug) || slug.length > 100 || !DIGITS.test(ownerId) || !DIGITS.test(repoId)) {
    return null
  }
  return `https://github.com/apps/${slug}/installations/new/permissions?suggested_target_id=${ownerId}&repository_ids%5B%5D=${repoId}`
}

/** The Adamant repository id for a GitHub full name, compared without case. */
export function connectedRepositoryId(
  repo: Pick<ParsedGhRepo, 'owner' | 'name'>,
  connected: ReadonlyMap<string, string>,
): string | null {
  return connected.get(`${repo.owner}/${repo.name}`.toLowerCase()) ?? null
}
