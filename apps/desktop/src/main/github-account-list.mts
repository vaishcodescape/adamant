import { execFile } from 'node:child_process'
import { shell } from 'electron'
import { type GithubAccountRepo, type GithubAccountRepoList } from '@adamant/desktop-contract'
import { getAuthStatus, getGithubInstall, listRepositories } from './api-client'
import { githubLogin } from './avatar.mjs'
import {
  connectedRepositoryId,
  installPermissionsUrl,
  parseGhRepo,
  parseGhRepoLines,
  type ParsedGhRepo,
} from './github-account-repos.mjs'

const GH_JQ =
  '.[] | {id, owner: .owner.login, owner_id: .owner.id, name, private, admin: (.permissions.admin // false)}'
const GH_TIMEOUT_MS = 60_000

/** The last list this process showed. Connect uses it, so a repo id from the renderer cannot name a repo we did not list. */
let shown: ParsedGhRepo[] = []

function runGh(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      [
        'api',
        '--paginate',
        '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member',
        '--jq',
        GH_JQ,
      ],
      { timeout: GH_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error)
          return
        }
        resolve(stdout)
      },
    )
  })
}

async function listPublic(login: string): Promise<ParsedGhRepo[]> {
  const response = await fetch(
    `https://api.github.com/users/${login}/repos?per_page=100&sort=pushed&type=owner`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Adamant',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    },
  )
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${login}'s repositories.`)
  }
  const body: unknown = await response.json()
  if (!Array.isArray(body)) throw new Error("GitHub's repository list was not readable.")
  const repos: ParsedGhRepo[] = []
  for (const row of body) {
    const repo = parseGhRepo(
      typeof row === 'object' && row !== null ? { ...row, viewerLogin: login } : row,
    )
    if (repo === null) continue
    repos.push(repo)
  }
  return repos
}

async function connectedIds(): Promise<{
  ids: Map<string, string>
  error: string | null
}> {
  try {
    const rows = await listRepositories()
    return {
      ids: new Map(rows.map((row) => [`${row.owner}/${row.name}`.toLowerCase(), row.id])),
      error: null,
    }
  } catch (error) {
    return {
      ids: new Map(),
      error:
        error instanceof Error
          ? error.message
          : 'Could not check which repositories are connected.',
    }
  }
}

function toAccountRepos(
  repos: readonly ParsedGhRepo[],
  connected: ReadonlyMap<string, string>,
): GithubAccountRepo[] {
  return repos.map((repo) => ({
    id: repo.id,
    owner: repo.owner,
    name: repo.name,
    private: repo.private,
    admin: repo.admin,
    repositoryId: connectedRepositoryId(repo, connected),
  }))
}

/**
 * Repositories the signed-in person can see on GitHub. `gh` first, so private repositories
 * are included and the token never enters this process. Without `gh`, the public repositories
 * of the GitHub account they used to sign in to Adamant.
 */
export async function listGithubAccountRepos(): Promise<GithubAccountRepoList> {
  let repos: ParsedGhRepo[]
  let source: GithubAccountRepoList['source']
  try {
    repos = parseGhRepoLines(await runGh())
    source = 'gh'
  } catch {
    const status = await getAuthStatus()
    const login = status.state === 'signed-in' ? githubLogin(status.user.username) : null
    if (login === null) {
      throw new Error('gh is not signed in. Run gh auth login to list private repositories.')
    }
    repos = await listPublic(login)
    source = 'public'
  }
  shown = repos
  const connected = await connectedIds()
  return {
    source,
    repos: toAccountRepos(repos, connected.ids),
    connectedError: connected.error,
  }
}

/**
 * Opens GitHub's install page with this repository already selected. The id has to be one
 * `listGithubAccountRepos` just returned. The App slug comes from the API, not from the renderer.
 */
export async function openGithubAccountRepoInstall(githubRepoId: string): Promise<void> {
  const repo = shown.find((candidate) => candidate.id === githubRepoId)
  if (!repo) {
    throw new Error('Refresh the list, then connect that repository.')
  }
  const install = await getGithubInstall()
  if (!install.available || install.appSlug === null) {
    throw new Error(install.reason ?? 'The GitHub App is not available from this API.')
  }
  const url = installPermissionsUrl(install.appSlug, repo.ownerId, repo.id)
  if (url === null) throw new Error('Could not build the GitHub install link.')
  await shell.openExternal(url)
}
