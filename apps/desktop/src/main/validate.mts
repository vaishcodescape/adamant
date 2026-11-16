// `import type`, not inline `type` names: an all-inline import still loads the
// module at runtime, and the tests run this file without a bundler.
import type {
  ApiRunDetail,
  ApiUser,
  AuditEvent,
  GithubInstallationStatus,
  LatestPatch,
  PatchFile,
  PrPublication,
  Repository,
  RunKind,
  RunStatus,
  RunSummary,
  SandboxResult,
  SandboxVerdict,
  UserSettings,
} from '@adamant/desktop-contract'

/**
 * The API is ours, but a proxy, an older server or a bug can still answer with
 * something else. Main checks the shape before the renderer builds on it, so a
 * bad response is one clear error instead of a blank screen.
 */
export class BadResponseError extends Error {
  constructor(what: string) {
    // The person sees `bad_response`'s words; what was malformed is for the log.
    super("Adamant's server sent a reply this version can't read. Update Adamant and try again.")
    console.error(`[api] unexpected ${what} in a reply; is ADAMANT_API_URL the Adamant API?`)
  }
}

const RUN_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'report_only',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
]

const RUN_KINDS: readonly RunKind[] = ['ci', 'cd', 'security', 'conflict']

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function runSummary(v: unknown): RunSummary {
  if (
    !isObject(v) ||
    !isString(v.id) ||
    !isString(v.repositoryId) ||
    !isString(v.sourceSha) ||
    !isString(v.targetBranch) ||
    !RUN_STATUSES.includes(v.status as RunStatus) ||
    typeof v.version !== 'number' ||
    !isString(v.createdAt) ||
    !isString(v.updatedAt)
  ) {
    throw new BadResponseError('run')
  }
  return {
    id: v.id,
    repositoryId: v.repositoryId,
    sourceSha: v.sourceSha,
    targetBranch: v.targetBranch,
    status: v.status as RunStatus,
    ...(isString(v.kind) && RUN_KINDS.includes(v.kind as RunKind)
      ? { kind: v.kind as RunKind }
      : { kind: 'ci' as const }),
    ...(v.execution === 'local' || v.execution === 'worker'
      ? { execution: v.execution }
      : {}),
    version: v.version,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    // Only a GitHub pull request link is passed on: the renderer opens it in the browser.
    ...(typeof v.prNumber === 'number' &&
    Number.isInteger(v.prNumber) &&
    v.prNumber > 0 &&
    isString(v.prUrl) &&
    /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(v.prUrl)
      ? { prNumber: v.prNumber, prUrl: v.prUrl }
      : {}),
  }
}

function auditEvent(v: unknown): AuditEvent {
  if (!isObject(v) || !isString(v.id) || !isString(v.eventType) || !isString(v.createdAt)) {
    throw new BadResponseError('audit event')
  }
  return {
    id: v.id,
    runId: isString(v.runId) ? v.runId : null,
    eventType: v.eventType,
    payload: isObject(v.payload) ? v.payload : {},
    actorUserId: isString(v.actorUserId) ? v.actorUserId : null,
    createdAt: v.createdAt,
  }
}

export function runList(body: unknown): RunSummary[] {
  if (!isObject(body) || !Array.isArray(body.runs)) throw new BadResponseError('run list')
  return body.runs.map(runSummary)
}

const SANDBOX_VERDICTS: readonly SandboxVerdict[] = ['pass', 'fail', 'timeout', 'error']

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function sandboxResult(v: unknown): SandboxResult {
  if (
    !isObject(v) ||
    !isCount(v.attempt) ||
    !SANDBOX_VERDICTS.includes(v.verdict as SandboxVerdict) ||
    !isString(v.createdAt)
  ) {
    throw new BadResponseError('sandbox result')
  }
  return {
    attempt: v.attempt,
    verdict: v.verdict as SandboxVerdict,
    durationMs: isCount(v.durationMs) ? v.durationMs : null,
    createdAt: v.createdAt,
  }
}

/** The renderer offers this link to the browser, so only an https URL gets through. */
function httpsUrl(v: unknown): string | null {
  if (!isString(v)) return null
  try {
    const parsed = new URL(v)
    return parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

function prPublication(v: unknown): PrPublication | null {
  if (v === null || v === undefined) return null
  const url = isObject(v) ? httpsUrl(v.url) : null
  if (!isObject(v) || !isCount(v.number) || v.number === 0 || url === null) {
    throw new BadResponseError('pull request')
  }
  return {
    number: v.number,
    url,
    headSha: isString(v.headSha) ? v.headSha : null,
    body: typeof v.body === 'string' ? v.body : null,
  }
}

function patchFile(v: unknown): PatchFile {
  if (!isObject(v) || !isString(v.path) || !isCount(v.additions) || !isCount(v.deletions)) {
    throw new BadResponseError('patch file')
  }
  return { path: v.path, additions: v.additions, deletions: v.deletions }
}

function latestPatch(v: unknown): LatestPatch | null {
  if (v === null || v === undefined) return null
  if (!isObject(v) || typeof v.diff !== 'string' || !Array.isArray(v.files)) {
    throw new BadResponseError('patch')
  }
  return { diff: v.diff, truncated: v.truncated === true, files: v.files.map(patchFile) }
}

export function runDetail(body: unknown): ApiRunDetail {
  if (!isObject(body) || !Array.isArray(body.auditEvents)) throw new BadResponseError('run detail')
  return {
    run: runSummary(body.run),
    auditEvents: body.auditEvents.map(auditEvent),
    // An API from before these fields existed sends none of them: no results, no PR, no patch.
    sandboxResults: Array.isArray(body.sandboxResults)
      ? body.sandboxResults.map(sandboxResult)
      : [],
    prPublication: prPublication(body.prPublication),
    latestPatch: latestPatch(body.latestPatch),
  }
}

export function createdRun(body: unknown): RunSummary {
  if (!isObject(body)) throw new BadResponseError('run')
  return runSummary(body.run)
}

export function repositoryList(body: unknown): Repository[] {
  if (!isObject(body) || !Array.isArray(body.repositories)) {
    throw new BadResponseError('repository list')
  }
  return body.repositories.map((r) => {
    if (!isObject(r) || !isString(r.id) || !isString(r.owner) || !isString(r.name)) {
      throw new BadResponseError('repository')
    }
    return {
      id: r.id,
      owner: r.owner,
      name: r.name,
      defaultBranch: isString(r.defaultBranch) ? r.defaultBranch : 'main',
    }
  })
}

// The three patterns below mirror `GithubOwnerSchema`, `GithubRepoNameSchema` and the install
// URL pattern in contract/src/index.ts. Main cannot import the contract package (it would pull
// zod into the bundle), so the shapes are restated here and a test holds the two together.
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
const GITHUB_REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/
const GITHUB_INSTALL_URL =
  /^https:\/\/github\.com\/apps\/([a-z0-9]+(?:-[a-z0-9]+)*)\/installations\/new$/
const GITHUB_APP_SLUG_MAX_LENGTH = 100
const BRANCH_MAX_LENGTH = 1024

/**
 * The owner and name of one GitHub repository, as the renderer typed them. They go into a query
 * string, so anything that is not a single owner and a single repository name is refused here.
 */
export function githubRepositoryRef(
  owner: unknown,
  name: unknown,
): { owner: string; name: string } {
  if (
    typeof owner !== 'string' ||
    typeof name !== 'string' ||
    !GITHUB_OWNER.test(owner) ||
    !GITHUB_REPO_NAME.test(name) ||
    name.toLowerCase().endsWith('.git')
  ) {
    throw new Error('Enter a repository as owner/name.')
  }
  return { owner, name }
}

/**
 * The page GET /github/install names. Main hands this URL to the operating system, so only the
 * GitHub Apps install shape gets through: https, github.com, one App slug, nothing after it.
 */
export function githubInstallUrl(body: unknown): { url: string; appSlug: string } {
  const url = isObject(body) ? body.url : undefined
  const match = typeof url === 'string' ? GITHUB_INSTALL_URL.exec(url) : null
  const appSlug = match?.[1]
  if (typeof url !== 'string' || appSlug === undefined) {
    throw new BadResponseError('GitHub App install link')
  }
  if (appSlug.length > GITHUB_APP_SLUG_MAX_LENGTH) {
    throw new BadResponseError('GitHub App install link')
  }
  return { url, appSlug }
}

export function installationStatus(body: unknown): GithubInstallationStatus {
  if (
    !isObject(body) ||
    typeof body.owner !== 'string' ||
    typeof body.name !== 'string' ||
    !GITHUB_OWNER.test(body.owner) ||
    !GITHUB_REPO_NAME.test(body.name) ||
    !isString(body.defaultBranch) ||
    body.defaultBranch.length > BRANCH_MAX_LENGTH
  ) {
    throw new BadResponseError('installation status')
  }
  return { owner: body.owner, name: body.name, defaultBranch: body.defaultBranch }
}

export function user(body: unknown): ApiUser {
  const u = isObject(body) ? body.user : undefined
  if (!isObject(u) || !isString(u.id) || !isString(u.username)) throw new BadResponseError('user')
  const name = isString(u.name) ? u.name.trim() : ''
  return {
    id: u.id,
    username: u.username,
    name: name.length > 0 ? name : u.username,
    email: isString(u.email) ? u.email : null,
    providers: Array.isArray(u.providers) ? u.providers.filter(isString) : [],
    ...(Array.isArray(u.githubAccountIds)
      ? {
          githubAccountIds: u.githubAccountIds.filter(
            (id): id is string => isString(id) && /^\d+$/.test(id),
          ),
        }
      : {}),
  }
}

export function settings(body: unknown): UserSettings {
  if (!isObject(body) || typeof body.autoMerge !== 'boolean') throw new BadResponseError('settings')
  return { autoMerge: body.autoMerge }
}

export interface CliLoginStart {
  loginId: string
  pollSecret: string
  beginPath: string
  userCode: string
}

export function cliLoginStart(body: unknown): CliLoginStart {
  if (
    !isObject(body) ||
    !isString(body.loginId) ||
    !isString(body.pollSecret) ||
    !isString(body.userCode) ||
    !isString(body.beginPath) ||
    !body.beginPath.startsWith('/auth/github/cli/begin?')
  ) {
    throw new BadResponseError('sign-in response')
  }
  return {
    loginId: body.loginId,
    pollSecret: body.pollSecret,
    beginPath: body.beginPath,
    userCode: body.userCode,
  }
}

/** The `error` string the API puts in a JSON failure, if it sent one. */
export function apiErrorMessage(body: unknown): string | null {
  if (!isObject(body) || !isString(body.error)) return null
  return body.error.slice(0, 300)
}

/** The short reference the API logs a failure under, to quote when reporting it. */
export function apiErrorReference(body: unknown): string | null {
  if (!isObject(body) || typeof body.reference !== 'string') return null
  return /^[0-9a-f]{8}$/.test(body.reference) ? body.reference : null
}

export function isPending(body: unknown): boolean {
  return isObject(body) && body.status === 'pending'
}

export function sessionToken(body: unknown): string | null {
  if (!isObject(body) || !isString(body.token)) return null
  // Same alphabet the API's auth middleware accepts.
  return /^[A-Za-z0-9_-]{1,512}$/.test(body.token) ? body.token : null
}
