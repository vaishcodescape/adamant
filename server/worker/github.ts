import { ConflictRepairSchema, type ConflictRepair } from '@adamant/contract'
import { z } from 'zod'
import { createPrivateKey, createSign } from 'node:crypto'
import { UnsafeOutboundUrlError, validateSafeOutboundHttpsUrl } from '../shared/url-safety.ts'

/**
 * The GitHub App side of the agent's tools. An installation token is minted
 * for each call and kept in a local, never stored on a run, in a checkpoint,
 * in a prompt or in the sandbox (docs/backend-architecture.md#identity).
 */
export interface GitHubAppConfig {
  readonly appId: string
  /** PKCS#8 or PKCS#1 PEM. Read from the environment by the worker only. */
  readonly privateKey: string
  readonly apiBaseUrl?: string
  readonly appSlug?: string
  readonly botUserId?: number | string
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

const DEFAULT_API = 'https://api.github.com'
const JWT_LIFETIME_SECONDS = 540
const MAX_JOB_LOG_CHARS = 200_000
const USER_AGENT = 'adamant-heal-agent'
/**
 * A hung connection would otherwise hold the heal, and its job slot, until
 * graphile-worker's lock expires hours later. Log downloads get longer: they
 * are large and served from blob storage.
 */
const API_TIMEOUT_MS = 30_000
const LOG_TIMEOUT_MS = 120_000
/** A token this close to its expiry is not reused: a long push could outlive it. */
const TOKEN_REUSE_MARGIN_MS = 5 * 60_000
/** Failed jobs in a matrix can run to dozens; this bounds sockets and memory. */
const LOG_DOWNLOAD_CONCURRENCY = 4
const PAGE_SIZE = 100
/** 10,000 installations or repositories; past that a sync would hold its slot too long. */
const MAX_PAGES = 100

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

/** Why `privateKey` cannot sign an App JWT, or null when it can. */
export function privateKeyProblem(privateKey: string): string | null {
  try {
    createPrivateKey(privateKey)
    return null
  } catch {
    // GitHub lists each key's fingerprint where the key was generated, and it is the
    // only thing on that page to copy.
    return privateKey.trim().startsWith('SHA256:')
      ? "GITHUB_APP_PRIVATE_KEY is the key's SHA256 fingerprint, not the key. Generate a private key on the GitHub App's settings page and paste the downloaded .pem."
      : 'GITHUB_APP_PRIVATE_KEY is not a PEM private key. Paste the .pem GitHub downloaded.'
  }
}

/** Short-lived App JWT. Only used to mint an installation token. */
function appJwt(config: GitHubAppConfig, now = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64url(
    JSON.stringify({ iat: now - 60, exp: now + JWT_LIFETIME_SECONDS, iss: config.appId }),
  )
  let signature: Buffer
  try {
    signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(config.privateKey)
  } catch {
    // OpenSSL's own message ("DECODER routines::unsupported") is what the run would show.
    throw new Error(
      privateKeyProblem(config.privateKey) ?? 'GITHUB_APP_PRIVATE_KEY could not sign the App JWT.',
    )
  }

  return `${header}.${payload}.${base64url(signature)}`
}

/** `fn` over `items` with at most `limit` in flight. Results keep the input order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length)
  const queue = items.map((item, index) => ({ item, index }))
  const lane = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      results[next.index] = await fn(next.item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return results
}

/**
 * The last `maxChars` of a response body, read as a stream. A job log can be
 * hundreds of megabytes; only its tail is wanted, so the whole thing is never
 * held in memory.
 */
async function readTail(response: Response, maxChars: number): Promise<string> {
  const body = response.body
  if (!body) return (await response.text()).slice(-maxChars)

  const decoder = new TextDecoder()
  const reader = body.getReader()
  let tail = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    tail += decoder.decode(value, { stream: true })
    if (tail.length > maxChars * 2) tail = tail.slice(-maxChars)
  }
  tail += decoder.decode()
  return tail.slice(-maxChars)
}

export interface WorkflowJob {
  readonly id: number
  readonly name: string
  readonly conclusion: string | null
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[]
}

/** One failed step of a failed job, by the names GitHub shows. */
export interface FailedStep {
  readonly workflowPath: string
  readonly job: string
  readonly step: string
  readonly workflowName?: string
}

export interface AppInstallation {
  readonly id: number
  readonly accountLogin: string
  readonly accountType: string
  readonly accountId: number | null
  readonly suspended: boolean
  /** What the account granted, which lags what the App requests until someone accepts. */
  readonly permissions: Readonly<Record<string, string>>
}

export interface InstallationRepository {
  readonly id: number
  readonly owner: string
  readonly name: string
  readonly defaultBranch: string
  readonly archived: boolean
}

export interface WorkflowRunSummary {
  readonly name: string
  readonly conclusion: string | null
  readonly headBranch: string | null
  readonly headRepositoryId: number | null
}

export interface DisambiguatedPrResult {
  readonly number: number
  readonly url: string
  readonly headSha: string
  readonly state: 'open' | 'closed'
  readonly merged: boolean
  readonly closedByMaintainer?: boolean | undefined
  readonly mergeVerified?: boolean | undefined
  readonly outcomeReason?: string | undefined
}

export interface FindPullRequestInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly head: string
  readonly expectedBase: string
  readonly candidateHeadSha: string
  readonly botUserId?: number | string | undefined
  readonly botAppId?: number | string | undefined
  readonly botLogin?: string | undefined
}

export interface GetOrCreatePullRequestInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly head: string
  readonly base: string
  readonly title: string
  readonly body: string
  readonly candidateHeadSha: string
  readonly botUserId?: number | string | undefined
  readonly botAppId?: number | string | undefined
  readonly botLogin?: string | undefined
}

export interface GetOrCreatePullRequestResult {
  readonly number: number
  readonly url: string
  readonly headSha: string
  readonly state?: 'open' | 'closed' | undefined
  readonly created: boolean
  readonly reopened?: boolean | undefined
  readonly merged?: boolean | undefined
  readonly mergeVerified?: boolean | undefined
  readonly closedByMaintainer?: boolean | undefined
  readonly outcomeReason?: string | undefined
}

export interface VerifyStandardMergeInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly prNumber: number
  readonly candidateHeadSha: string
  readonly baseSha: string
  readonly verifiedCommitShas?: readonly string[] | undefined
}

export interface VerifySquashMergeInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly prNumber: number
  readonly candidateHeadSha: string
  readonly baseSha: string
  readonly candidateDiff?: string | undefined
}

export interface VerifyRebaseMergeInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly prNumber: number
  readonly candidateHeadSha: string
  readonly baseSha: string
  readonly candidateCommits: readonly { readonly sha: string; readonly treeSha: string }[]
}

export interface MergeVerificationResult {
  readonly verified: boolean
  readonly strategy: 'merge' | 'squash' | 'rebase' | 'unknown'
  readonly reason?: string | undefined
}

export interface VerifyMergedPrInput {
  readonly installationId: string
  readonly owner: string
  readonly name: string
  readonly prNumber: number
  readonly candidateHeadSha: string
  readonly baseSha: string
  readonly candidateDiff?: string | undefined
  readonly candidateCommits?:
    readonly { readonly sha: string; readonly treeSha: string }[] | undefined
  readonly verifiedCommitShas?: readonly string[] | undefined
}

/** GitHub's GraphQL view of one pull request, as a conflict request needs it. */
export interface PullRequestConflictState {
  /** `OPEN`, `CLOSED` or `MERGED`. */
  readonly state: string
  readonly isCrossRepository: boolean
  /** `CONFLICTING`, `MERGEABLE` or `UNKNOWN` while GitHub is still computing it. */
  readonly mergeable: string
  readonly headRefName: string
  readonly headRefOid: string
  readonly baseRefName: string
  readonly baseRefOid: string
}

/** What the App's webhook settings say; `hasSecret` only, the secret is never read. */
export interface AppWebhook {
  readonly url: string | null
  readonly hasSecret: boolean
  readonly events: readonly string[]
  /** What the App requests, e.g. `{ contents: 'write' }`. */
  readonly permissions: Readonly<Record<string, string>>
}

export interface InstallationTokenScope {
  /** Restricts the minted token to specific repository names under this installation (max 20). */
  readonly repositories?: readonly string[] | undefined
  /** Narrows installation permissions to an explicit least-privilege subset. */
  readonly permissions?: Readonly<Record<string, 'read' | 'write'>> | undefined
}

export interface GitHubClient {
  installationToken(installationId: string, scope?: InstallationTokenScope): Promise<string>
  /** Evicts cached installation token(s) for `installationId` (or all if omitted), forcing fresh mint on next call. */
  invalidateInstallationToken(installationId?: string): void
  failedJobLogs(input: {
    installationId: string
    owner: string
    name: string
    headSha: string
  }): Promise<string>
  /** The steps that failed at this commit, so the sandbox can run the same ones. */
  failedSteps(input: {
    installationId: string
    owner: string
    name: string
    headSha: string
  }): Promise<FailedStep[]>
  createPullRequest(input: {
    installationId: string
    owner: string
    name: string
    head: string
    base: string
    title: string
    body: string
  }): Promise<{ number: number; url: string }>
  /**
   * Merges `prNumber` only if its head is `headRef` on this repository at
   * commit `headSha`, and it is still open. The number alone is not proof it is
   * this run's PR, and the branch alone is not proof its tip was tested.
   */
  mergePullRequest(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
    headRef: string
    headSha: string
    commitTitle: string
    preserveMergeHistory?: boolean
  }): Promise<void>
  /** Every installation of the App, across all pages. */
  listInstallations(): Promise<AppInstallation[]>
  /** The repositories one installation can reach, across all pages. */
  listInstallationRepositories(installationId: string): Promise<InstallationRepository[]>
  /** The newest commit on `branch`, or null when it does not exist. */
  branchHead(input: {
    installationId: string
    owner: string
    name: string
    branch: string
  }): Promise<string | null>
  /**
   * The newest commit on `branch` and the workflow runs at that commit. Null when the
   * branch does not exist, as in an empty repository.
   */
  headWorkflowRuns(input: {
    installationId: string
    owner: string
    name: string
    branch: string
  }): Promise<{ headSha: string; runs: WorkflowRunSummary[] } | null>
  pullRequestState(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
  }): Promise<{
    state: string
    merged: boolean
    /** Head branch ref. Present only when the PR was fetched from the API. */
    headRef: string
    /** Head commit SHA. */
    headSha: string
    /** Full repository name in `owner/name` form, lowercased. Null when fork is deleted. */
    headRepoFullName: string | null
    /**
     * GitHub's mergeable flag for the PR head against its base. `true` = clean,
     * `false` = conflicts, `null` = GitHub has not computed it yet. The REST
     * endpoint returns null when the merge is still being evaluated, so callers
     * must treat null as "unknown" and fail closed rather than assume resolved.
     */
    mergeable: boolean | null
  }>
  conflictingPullRequests?(input: {
    installationId: string
    owner: string
    name: string
  }): Promise<ConflictRepair[]>
  /** One pull request's merge state, read for a conflict request; null when it does not exist. */
  pullRequestForConflict?(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
  }): Promise<PullRequestConflictState | null>
  /** How two commits diverge: `aheadBy` commits `head` has that `base` lacks, `behindBy` the reverse. */
  compareCommits?(input: {
    installationId: string
    owner: string
    name: string
    base: string
    head: string
  }): Promise<{ aheadBy: number; behindBy: number }>
  getFileContents?(input: {
    installationId: string
    owner: string
    name: string
    path: string
    ref?: string
  }): Promise<string | null>
  listFiles?(input: {
    installationId: string
    owner: string
    name: string
    ref: string
  }): Promise<string[]>
  appWebhook(): Promise<AppWebhook>
  findPullRequestByHead(input: FindPullRequestInput): Promise<DisambiguatedPrResult | null>
  pullRequestClosedBy(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
  }): Promise<{
    closedById: number | null
    closedByLogin: string | null
    closedByType?: string | null
  }>
  getCommit?(input: { installationId: string; owner: string; name: string; ref: string }): Promise<{
    sha: string
    parents: readonly { sha: string }[]
    tree: { sha: string }
    commit: {
      message: string
      author?: { name?: string; email?: string } | null
    }
    author?: { login?: string } | null
  }>
  getPullRequest?(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
  }): Promise<{
    number: number
    html_url: string
    state: string
    merged: boolean
    merged_at: string | null
    merge_commit_sha: string | null
    head: { ref: string; sha: string; repo: { full_name: string } | null }
    base: { ref: string; sha: string; repo: { full_name: string } | null }
  }>
  updatePullRequest?(input: {
    installationId: string
    owner: string
    name: string
    prNumber: number
    title?: string
    body?: string
    state?: 'open' | 'closed'
    base?: string
  }): Promise<{ number: number; url: string }>
  getOrCreatePullRequest(input: GetOrCreatePullRequestInput): Promise<GetOrCreatePullRequestResult>
  verifyStandardMergeCommit(input: VerifyStandardMergeInput): Promise<MergeVerificationResult>
  verifySquashMerge(input: VerifySquashMergeInput): Promise<MergeVerificationResult>
  verifyRebaseMerge(input: VerifyRebaseMergeInput): Promise<MergeVerificationResult>
  verifyMergedPullRequest(input: VerifyMergedPrInput): Promise<MergeVerificationResult>
}

/** Read back before a merge. Anything else on the PR is ignored. */
interface PullRequestHead {
  readonly state: string
  readonly merged: boolean
  /** True when the head merges cleanly, false when it conflicts, null when GitHub has not evaluated it yet. */
  readonly mergeable: boolean | null
  readonly head: {
    readonly ref: string
    readonly sha: string
    readonly repo: { readonly full_name: string } | null
  }
}

export class AmbiguousPullRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AmbiguousPullRequestError'
  }
}

export class PullRequestBaseMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PullRequestBaseMismatchError'
  }
}

export class GitHubApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
  }
}

export class GitHubTreeTruncatedError extends Error {
  constructor(
    message = 'GitHub recursive tree response was truncated (repository exceeds tree limit)',
  ) {
    super(message)
    this.name = 'GitHubTreeTruncatedError'
  }
}

/** Only full object ids go into a compare path, never a ref someone typed. */
function assertSha(value: string): void {
  if (!/^[0-9a-f]{40}$/i.test(value)) throw new Error('Expected a full commit SHA')
}

const GITHUB_APP_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/

function parsePositiveIntId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[1-9][0-9]*$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function normalizeAppSlugToBotLogin(slug: unknown): string | null {
  if (typeof slug !== 'string') return null
  const normalized = slug.trim().toLowerCase()
  if (!GITHUB_APP_SLUG_PATTERN.test(normalized)) return null
  return `${normalized}[bot]`
}

function parseBotLogin(login: unknown): string | null {
  if (typeof login !== 'string') return null
  const normalized = login.trim().toLowerCase()
  if (!normalized.endsWith('[bot]')) return null
  const slug = normalized.slice(0, -'[bot]'.length)
  if (!GITHUB_APP_SLUG_PATTERN.test(slug)) return null
  return normalized
}

export function createGitHubClient(config: GitHubAppConfig, fetchImpl?: FetchLike): GitHubClient {
  let api: string
  try {
    api = validateSafeOutboundHttpsUrl(config.apiBaseUrl ?? DEFAULT_API, {
      label: 'GitHub API base URL',
    })
  } catch (error) {
    if (error instanceof UnsafeOutboundUrlError) {
      throw new GitHubApiError(400, error.message)
    }
    throw error
  }
  const doFetch: FetchLike = fetchImpl ?? ((url, init) => fetch(url, init))

  async function call(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    accept = 'application/vnd.github+json',
    timeoutMs = API_TIMEOUT_MS,
    allowRedirect = false,
  ): Promise<Response> {
    const response = await doFetch(`${api}${path}`, {
      method,
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        'user-agent': USER_AGENT,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: allowRedirect ? 'follow' : 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!response.ok) {
      if (response.status === 401) {
        // Evict revoked/expired installation token immediately so subsequent retries re-mint cleanly.
        evictCachedTokenValue(token)
      }
      // The body can echo request headers; only the status and path are kept.
      throw new GitHubApiError(
        response.status,
        `GitHub ${method} ${path} failed: ${response.status}`,
      )
    }

    return response
  }

  async function json<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
    const response = await call(token, method, path, body)
    return (await response.json()) as T
  }

  /** Failed Actions runs and their jobs, shared by the log download and the step resolver. */
  const actionListings = new Map<
    string,
    {
      at: number
      runs: { id: number; conclusion: string | null; path?: string; name?: string }[]
      jobs: Map<number, WorkflowJob[]>
    }
  >()

  async function failedActions(token: string, repo: string, headSha: string) {
    const key = `${repo}\0${headSha}`
    const cached = actionListings.get(key)
    if (cached && Date.now() - cached.at < 60_000) return cached
    try {
      const listed = await json<{
        workflow_runs?: { id: number; conclusion: string | null; path?: string; name?: string }[]
      }>(
        token,
        'GET',
        `/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(headSha)}&status=completed&per_page=20`,
      )
      const runs = (listed.workflow_runs ?? []).filter((run) => run.conclusion === 'failure')
      const jobLists = await Promise.all(
        runs.map((run) =>
          json<{ jobs?: WorkflowJob[] }>(
            token,
            'GET',
            `/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
          ),
        ),
      )
      const jobs = new Map(runs.map((run, index) => [run.id, jobLists[index]?.jobs ?? []]))
      const entry = { at: Date.now(), runs, jobs }
      if (actionListings.size >= 50) {
        const oldest = actionListings.keys().next().value
        if (oldest !== undefined) actionListings.delete(oldest)
      }
      actionListings.set(key, entry)
      return entry
    } catch (error) {
      actionListings.delete(key)
      throw error
    }
  }

  /** The newest commit on a branch, or null when the branch does not exist. */
  async function branchHeadSha(
    token: string,
    repo: string,
    branch: string,
  ): Promise<string | null> {
    try {
      const head = await json<{ commit?: { sha?: string } }>(
        token,
        'GET',
        `/repos/${repo}/branches/${encodeURIComponent(branch)}`,
      )
      return head.commit?.sha ?? null
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null
      throw error
    }
  }

  /** Calls made as the App itself, signed with a fresh JWT. */
  function appJson<T>(path: string): Promise<T> {
    return json<T>(appJwt(config), 'GET', path)
  }

  let appBotLoginPromise: Promise<string | null> | null = null
  const botUserIdsByLogin = new Map<string, Promise<number | null>>()

  async function resolveConfiguredAppBotLogin(): Promise<string | null> {
    if (!appBotLoginPromise) {
      appBotLoginPromise = (async () => {
        const app = await appJson<{ id?: unknown; slug?: unknown }>('/app')
        if (app.id !== undefined && String(app.id).trim() !== String(config.appId).trim()) {
          return null
        }
        return normalizeAppSlugToBotLogin(app.slug)
      })()
    }
    try {
      const login = await appBotLoginPromise
      if (login === null) {
        appBotLoginPromise = null
      }
      return login
    } catch {
      appBotLoginPromise = null
      return null
    }
  }

  async function resolveBotUserId(
    installationId: string,
    expectedLogin: string,
  ): Promise<number | null> {
    let pending = botUserIdsByLogin.get(expectedLogin)
    if (!pending) {
      pending = (async () => {
        const token = await client.installationToken(installationId)
        const user = await json<{ id?: unknown; login?: unknown; type?: unknown }>(
          token,
          'GET',
          `/users/${encodeURIComponent(expectedLogin)}`,
        )
        const id = parsePositiveIntId(user.id)
        const login = typeof user.login === 'string' ? user.login.trim().toLowerCase() : null
        const type = typeof user.type === 'string' ? user.type : null
        if (id === null || login !== expectedLogin) return null
        if (type !== null && type !== 'Bot') return null
        return id
      })()
      botUserIdsByLogin.set(expectedLogin, pending)
    }
    try {
      const resolved = await pending
      if (resolved === null) {
        botUserIdsByLogin.delete(expectedLogin)
      }
      return resolved
    } catch {
      botUserIdsByLogin.delete(expectedLogin)
      return null
    }
  }

  async function resolveExpectedBotIdentity(
    input: FindPullRequestInput,
  ): Promise<{ botUserId: number; botLogin: string | null } | null> {
    // Reject mismatched or empty botAppId, and never treat an App ID as a GitHub User ID.
    if (input.botAppId !== undefined) {
      const normalizedAppId = String(input.botAppId).trim()
      if (!normalizedAppId || normalizedAppId !== String(config.appId).trim()) {
        return null
      }
    }

    let inputBotLogin: string | null = null
    if (input.botLogin !== undefined) {
      inputBotLogin = parseBotLogin(input.botLogin)
      if (inputBotLogin === null) return null
    }

    let configBotLogin: string | null = null
    if (config.appSlug !== undefined) {
      configBotLogin = normalizeAppSlugToBotLogin(config.appSlug)
      if (configBotLogin === null) return null
    }

    if (inputBotLogin !== null && configBotLogin !== null && inputBotLogin !== configBotLogin) {
      return null
    }

    let inputBotUserId: number | null = null
    if (input.botUserId !== undefined) {
      inputBotUserId = parsePositiveIntId(input.botUserId)
      if (inputBotUserId === null) return null
    }

    let configBotUserId: number | null = null
    if (config.botUserId !== undefined) {
      configBotUserId = parsePositiveIntId(config.botUserId)
      if (configBotUserId === null) return null
    }

    if (inputBotUserId !== null && configBotUserId !== null && inputBotUserId !== configBotUserId) {
      return null
    }

    const explicitBotUserId = inputBotUserId ?? configBotUserId
    let expectedLogin = inputBotLogin ?? configBotLogin

    if (explicitBotUserId !== null) {
      return { botUserId: explicitBotUserId, botLogin: expectedLogin }
    }

    if (expectedLogin === null) {
      expectedLogin = await resolveConfiguredAppBotLogin()
      if (expectedLogin === null) return null
    }

    const resolvedUserId = await resolveBotUserId(input.installationId, expectedLogin)
    if (resolvedUserId === null) return null

    return { botUserId: resolvedUserId, botLogin: expectedLogin }
  }

  /** GitHub pages at 100; a short page is the last one. */
  async function allPages<T>(fetchPage: (page: number) => Promise<T[]>): Promise<T[]> {
    const items: T[] = []
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const batch = await fetchPage(page)
      items.push(...batch)
      if (batch.length < PAGE_SIZE) break
    }
    return items
  }

  /**
   * Installation tokens live an hour. One per installation is held in this
   * closure and reused until shortly before it expires, then minted again.
   * Memory only: never on a run, in a checkpoint, a prompt, a log or the
   * sandbox (docs/backend-architecture.md#identity). A failed mint is dropped
   * so the next call tries again; concurrent first callers share one mint.
   */
  const tokens = new Map<string, Promise<{ token: string; expiresAt: number }>>()
  const cacheKeyByToken = new Map<string, string>()
  const activeTokenByKey = new Map<string, string>()

  function evictCachedTokenValue(token: string): void {
    const cacheKey = cacheKeyByToken.get(token)
    if (!cacheKey) return
    cacheKeyByToken.delete(token)
    if (activeTokenByKey.get(cacheKey) === token) {
      tokens.delete(cacheKey)
      activeTokenByKey.delete(cacheKey)
    }
  }

  function evictInstallationCache(installationId?: string): void {
    if (installationId === undefined) {
      tokens.clear()
      cacheKeyByToken.clear()
      activeTokenByKey.clear()
      return
    }
    const prefix = `${installationId}\0`
    for (const key of [...tokens.keys()]) {
      if (key === installationId || key.startsWith(prefix)) {
        tokens.delete(key)
        activeTokenByKey.delete(key)
      }
    }
    for (const [tok, key] of [...cacheKeyByToken.entries()]) {
      if (key === installationId || key.startsWith(prefix)) {
        cacheKeyByToken.delete(tok)
      }
    }
  }

  function assertSafeInstallationId(installationId: string): string {
    const trimmed = installationId.trim()
    if (!/^[A-Za-z0-9._-]+$/.test(trimmed) || trimmed === '.' || trimmed === '..') {
      throw new GitHubApiError(400, 'Invalid GitHub App installation ID.')
    }
    return trimmed
  }

  const ALLOWED_TOKEN_SCOPE_PERMISSIONS: Readonly<Record<string, 'read' | 'write'>> = {
    contents: 'write',
    pull_requests: 'write',
    actions: 'read',
    metadata: 'read',
    checks: 'read',
    issues: 'read',
    vulnerability_alerts: 'read',
  }

  function normalizeTokenScope(scope: InstallationTokenScope | undefined): {
    cacheKeySuffix: string
    body?: { repositories?: string[]; permissions?: Record<string, 'read' | 'write'> }
  } {
    if (!scope) return { cacheKeySuffix: '' }
    const body: { repositories?: string[]; permissions?: Record<string, 'read' | 'write'> } = {}
    let repoKey = ''
    if (scope.repositories !== undefined) {
      if (scope.repositories.length === 0 || scope.repositories.length > 20) {
        throw new GitHubApiError(400, 'Token repository scope must list 1 to 20 repositories.')
      }
      const normalizedRepos = [...new Set(scope.repositories)].sort()
      for (const repo of normalizedRepos) {
        if (!/^[A-Za-z0-9._-]+$/.test(repo) || repo === '.' || repo === '..') {
          throw new GitHubApiError(400, `Invalid repository name in token scope: ${repo}`)
        }
      }
      body.repositories = normalizedRepos
      repoKey = normalizedRepos.join(',')
    }
    let permKey = ''
    if (scope.permissions !== undefined) {
      const normalizedPerms: Record<string, 'read' | 'write'> = {}
      const entries = Object.entries(scope.permissions).sort(([a], [b]) => a.localeCompare(b))
      if (entries.length === 0) {
        throw new GitHubApiError(400, 'Token permission scope must not be empty.')
      }
      for (const [rawPerm, level] of entries) {
        const perm = rawPerm.trim().toLowerCase()
        const maxLevel = ALLOWED_TOKEN_SCOPE_PERMISSIONS[perm]
        if (!maxLevel) {
          throw new GitHubApiError(
            403,
            `Permission "${perm}" is excluded from least-privilege token scoping.`,
          )
        }
        if (maxLevel === 'read' && level !== 'read') {
          throw new GitHubApiError(
            403,
            `Permission "${perm}:${level}" exceeds read-only least-privilege boundary.`,
          )
        }
        normalizedPerms[perm] = level
      }
      body.permissions = normalizedPerms
      permKey = entries.map(([k, v]) => `${k.trim().toLowerCase()}:${v}`).join(',')
    }
    return {
      cacheKeySuffix: `\0repos=${repoKey}\0perms=${permKey}`,
      ...(Object.keys(body).length > 0 ? { body } : {}),
    }
  }

  async function mint(
    installationId: string,
    scopeBody?: { repositories?: string[]; permissions?: Record<string, 'read' | 'write'> },
  ): Promise<{ token: string; expiresAt: number }> {
    const safeId = encodeURIComponent(assertSafeInstallationId(installationId))
    const response = await doFetch(`${api}/app/installations/${safeId}/access_tokens`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${appJwt(config)}`,
        'user-agent': USER_AGENT,
        'x-github-api-version': '2022-11-28',
        ...(scopeBody ? { 'content-type': 'application/json' } : {}),
      },
      ...(scopeBody ? { body: JSON.stringify(scopeBody) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })

    if (!response.ok) {
      throw new GitHubApiError(
        response.status,
        `Could not mint an installation token: ${response.status}`,
      )
    }

    const body = (await response.json()) as { token?: string; expires_at?: string }
    if (!body.token) {
      throw new GitHubApiError(response.status, 'Installation token response had no token')
    }
    // Without an expiry nothing is assumed: the token is used once, as before.
    const expiresAt = body.expires_at ? Date.parse(body.expires_at) : 0
    return { token: body.token, expiresAt: Number.isNaN(expiresAt) ? 0 : expiresAt }
  }

  const client: GitHubClient = {
    invalidateInstallationToken(installationId) {
      evictInstallationCache(installationId)
    },

    async installationToken(installationId, scope) {
      const safeId = assertSafeInstallationId(installationId)
      const normalized = normalizeTokenScope(scope)
      const cacheKey = `${safeId}${normalized.cacheKeySuffix}`
      // Looked up before any await, so two callers in the same tick see one mint.
      const pending = tokens.get(cacheKey)
      if (pending) {
        const held = await pending.catch(() => null)
        if (held && held.expiresAt - Date.now() > TOKEN_REUSE_MARGIN_MS) return held.token
      }

      const minted = mint(safeId, normalized.body)
      tokens.set(cacheKey, minted)
      try {
        const result = await minted
        const previous = activeTokenByKey.get(cacheKey)
        if (previous && previous !== result.token) {
          cacheKeyByToken.delete(previous)
        }
        activeTokenByKey.set(cacheKey, result.token)
        cacheKeyByToken.set(result.token, cacheKey)
        return result.token
      } catch (error) {
        tokens.delete(cacheKey)
        throw error
      }
    },

    /** Failed jobs only. Downloading the whole run is the slow, noisy path. */
    async failedJobLogs({ installationId, owner, name, headSha }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      const listing = await failedActions(token, repo, headSha)
      if (listing.runs.length === 0) return ''

      const failedJobs = listing.runs.flatMap((run) =>
        (listing.jobs.get(run.id) ?? []).filter((job) => job.conclusion === 'failure'),
      )

      const sections = await mapLimit(failedJobs, LOG_DOWNLOAD_CONCURRENCY, async (job) => {
        // The endpoint answers 415 to `Accept: text/plain`; with the API media type it
        // redirects to the log file, which fetch follows (dropping the token cross-origin).
        const logs = await call(
          token,
          'GET',
          `/repos/${repo}/actions/jobs/${job.id}/logs`,
          undefined,
          'application/vnd.github+json',
          LOG_TIMEOUT_MS,
          true,
        )
        return `=== job: ${job.name} ===\n${await readTail(logs, MAX_JOB_LOG_CHARS)}`
      })

      return sections.join('\n\n')
    },

    async failedSteps({ installationId, owner, name, headSha }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      const listing = await failedActions(token, repo, headSha)
      return listing.runs
        .filter((run) => run.path)
        .flatMap((run) => {
          // A run started from another ref reports its path as `file@ref`.
          const workflowPath = (run.path ?? '').split('@')[0] ?? ''
          return (listing.jobs.get(run.id) ?? [])
            .filter((job) => job.conclusion === 'failure')
            .flatMap((job) =>
              (job.steps ?? [])
                .filter((step) => step.conclusion === 'failure')
                .map((step) => ({
                  workflowPath,
                  job: job.name,
                  step: step.name,
                  ...(run.name ? { workflowName: run.name } : {}),
                })),
            )
        })
    },

    async createPullRequest({ installationId, owner, name, head, base, title, body }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      const pr = await json<{ number: number; html_url: string }>(
        token,
        'POST',
        `/repos/${repo}/pulls`,
        { title, head, base, body, maintainer_can_modify: true },
      )

      return { number: pr.number, url: pr.html_url }
    },

    async mergePullRequest({
      installationId,
      owner,
      name,
      prNumber,
      headRef,
      headSha,
      commitTitle,
      preserveMergeHistory,
    }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`

      // The run's own PR has this head on this repo. A PR number is a small
      // integer that could name anyone's PR, so the head is read back and
      // checked here before the merge goes out, not taken on trust.
      const pr = await json<PullRequestHead>(token, 'GET', `/repos/${repo}/pulls/${prNumber}`)
      const headRepo = pr.head.repo?.full_name.toLowerCase() ?? null
      if (pr.head.ref !== headRef || headRepo !== `${owner}/${name}`.toLowerCase()) {
        throw new Error(
          `Refusing to merge PR #${prNumber}: its head is ${headRepo ?? '(deleted)'}:${pr.head.ref}, not ${owner}/${name}:${headRef}.`,
        )
      }
      if (pr.state !== 'open' || pr.merged) {
        throw new Error(
          `Refusing to merge PR #${prNumber}: it is ${pr.merged ? 'merged' : pr.state}.`,
        )
      }
      if (pr.head.sha.toLowerCase() !== headSha.toLowerCase()) {
        throw new Error(
          `Refusing to merge PR #${prNumber}: its head is ${pr.head.sha}, not the tested commit ${headSha}.`,
        )
      }

      // `sha` makes GitHub refuse (409) if the head moves after the read above.
      await json(token, 'PUT', `/repos/${repo}/pulls/${prNumber}/merge`, {
        merge_method: preserveMergeHistory ? 'merge' : 'squash',
        commit_title: commitTitle,
        sha: headSha,
      })
    },

    async conflictingPullRequests({ installationId, owner, name }) {
      const token = await client.installationToken(installationId)
      const result = await json<unknown>(token, 'POST', '/graphql', {
        query: `query($owner: String!, $name: String!) {
          repository(owner: $owner, name: $name) {
            pullRequests(first: 20, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) {
              nodes { number isDraft isCrossRepository mergeable headRefName headRefOid baseRefName baseRefOid }
            }
          }
        }`,
        variables: { owner, name },
      })
      const response = z
        .object({
          data: z.object({
            repository: z.object({
              pullRequests: z.object({
                nodes: z
                  .array(
                    z.object({
                      number: z.number().int().positive(),
                      isDraft: z.boolean(),
                      isCrossRepository: z.boolean(),
                      mergeable: z.string(),
                      headRefName: z.string(),
                      headRefOid: z.string(),
                      baseRefName: z.string(),
                      baseRefOid: z.string(),
                    }),
                  )
                  .max(20),
              }),
            }),
          }),
        })
        .parse(result)
      return response.data.repository.pullRequests.nodes.flatMap((pr) => {
        if (
          pr.isDraft ||
          pr.isCrossRepository ||
          pr.mergeable !== 'CONFLICTING' ||
          pr.headRefName.startsWith('adamant/') ||
          pr.baseRefName.startsWith('adamant/')
        )
          return []
        const repair = ConflictRepairSchema.safeParse({
          prNumber: pr.number,
          sourceBranch: pr.headRefName,
          sourceSha: pr.headRefOid,
          targetBranch: pr.baseRefName,
          targetSha: pr.baseRefOid,
        })
        return repair.success ? [repair.data] : []
      })
    },

    async pullRequestForConflict({ installationId, owner, name, prNumber }) {
      const token = await client.installationToken(installationId)
      const result = await json<unknown>(token, 'POST', '/graphql', {
        query: `query($owner: String!, $name: String!, $number: Int!) {
          repository(owner: $owner, name: $name) {
            pullRequest(number: $number) {
              state isCrossRepository mergeable headRefName headRefOid baseRefName baseRefOid
            }
          }
        }`,
        variables: { owner, name, number: prNumber },
      })
      // A missing pull request comes back as null beside a NOT_FOUND error, still with status 200.
      const response = z
        .object({
          data: z
            .object({
              repository: z
                .object({
                  pullRequest: z
                    .object({
                      state: z.string(),
                      isCrossRepository: z.boolean(),
                      mergeable: z.string(),
                      headRefName: z.string(),
                      headRefOid: z.string(),
                      baseRefName: z.string(),
                      baseRefOid: z.string(),
                    })
                    .nullable(),
                })
                .nullable(),
            })
            .nullable(),
        })
        .parse(result)
      return response.data?.repository?.pullRequest ?? null
    },

    async compareCommits({ installationId, owner, name, base, head }) {
      assertSha(base)
      assertSha(head)
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      // One commit per page: only the counts are read, not the commit list.
      const body = await json<{ ahead_by?: number; behind_by?: number }>(
        token,
        'GET',
        `/repos/${repo}/compare/${base}...${head}?per_page=1`,
      )
      return { aheadBy: body.ahead_by ?? 0, behindBy: body.behind_by ?? 0 }
    },

    async listInstallations() {
      type Raw = {
        id: number
        suspended_at?: string | null
        account?: { id?: number; login?: string; type?: string } | null
        permissions?: Record<string, string>
      }
      const raw = await allPages((page) =>
        appJson<Raw[]>(`/app/installations?per_page=${PAGE_SIZE}&page=${page}`),
      )
      return raw.map((installation) => ({
        id: installation.id,
        accountLogin: installation.account?.login ?? 'unknown',
        accountType: installation.account?.type ?? 'Organization',
        accountId: installation.account?.id ?? null,
        suspended: Boolean(installation.suspended_at),
        permissions: installation.permissions ?? {},
      }))
    },

    async listInstallationRepositories(installationId) {
      type Raw = {
        id: number
        name: string
        owner: { login: string }
        default_branch?: string
        archived?: boolean
      }
      const token = await client.installationToken(installationId)
      const raw = await allPages(async (page) => {
        const body = await json<{ repositories?: Raw[] }>(
          token,
          'GET',
          `/installation/repositories?per_page=${PAGE_SIZE}&page=${page}`,
        )
        return body.repositories ?? []
      })
      return raw.map((repo) => ({
        id: repo.id,
        owner: repo.owner.login,
        name: repo.name,
        defaultBranch: repo.default_branch ?? 'main',
        archived: Boolean(repo.archived),
      }))
    },

    async branchHead({ installationId, owner, name, branch }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      return branchHeadSha(token, repo, branch)
    },

    async headWorkflowRuns({ installationId, owner, name, branch }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      const headSha = await branchHeadSha(token, repo, branch)
      if (headSha === null) return null

      type Raw = {
        name?: string
        conclusion?: string | null
        head_branch?: string | null
        head_repository?: { id?: number } | null
      }
      const body = await json<{ workflow_runs?: Raw[] }>(
        token,
        'GET',
        `/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(headSha)}&per_page=${PAGE_SIZE}`,
      )
      return {
        headSha,
        runs: (body.workflow_runs ?? []).map((run) => ({
          name: run.name ?? 'workflow',
          conclusion: run.conclusion ?? null,
          headBranch: run.head_branch ?? null,
          headRepositoryId: run.head_repository?.id ?? null,
        })),
      }
    },

    async pullRequestState({ installationId, owner, name, prNumber }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      // Reuse PullRequestHead — it already contains every field we need.
      const pr = await json<PullRequestHead>(token, 'GET', `/repos/${repo}/pulls/${prNumber}`)
      return {
        state: pr.state,
        merged: pr.merged,
        headRef: pr.head.ref,
        headSha: pr.head.sha,
        headRepoFullName: pr.head.repo?.full_name.toLowerCase() ?? null,
        mergeable: pr.mergeable ?? null,
      }
    },

    async appWebhook() {
      const [hook, app] = await Promise.all([
        appJson<{ url?: string; secret?: string | null }>('/app/hook/config'),
        appJson<{ events?: string[]; permissions?: Record<string, string> }>('/app'),
      ])
      return {
        url: hook.url ?? null,
        // GitHub masks a set secret as asterisks and leaves the field out otherwise.
        hasSecret: Boolean(hook.secret),
        events: app.events ?? [],
        permissions: app.permissions ?? {},
      }
    },

    async getFileContents(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${input.owner}/${input.name}`
      const query = input.ref ? `?ref=${encodeURIComponent(input.ref)}` : ''
      try {
        const response = await call(
          token,
          'GET',
          `/repos/${repo}/contents/${input.path}${query}`,
          undefined,
          'application/vnd.github.raw+json',
        )
        return await response.text()
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) {
          return null
        }
        throw error
      }
    },

    async listFiles(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${input.owner}/${input.name}`
      const tree = await json<{
        tree?: Array<{ path?: string; type?: string }>
        truncated?: boolean
      }>(token, 'GET', `/repos/${repo}/git/trees/${encodeURIComponent(input.ref)}?recursive=1`)

      if (tree.truncated) {
        throw new GitHubTreeTruncatedError(
          `GitHub git tree for ${repo} at ${input.ref} was truncated: repository exceeds tree size limit`,
        )
      }

      return (tree.tree ?? [])
        .filter((item) => item.type === 'blob' && typeof item.path === 'string')
        .map((item) => item.path as string)
    },

    async findPullRequestByHead(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`
      const branch = input.head.includes(':') ? input.head.split(':').slice(-1)[0] : input.head
      const headQuery = `${input.owner}:${branch}`

      type RawPr = {
        number: number
        html_url: string
        state: string
        merged?: boolean
        merged_at?: string | null
        merge_commit_sha?: string | null
        head: { ref: string; sha: string; repo?: { full_name?: string } | null }
        base: { ref: string; sha?: string; repo?: { full_name?: string } | null }
      }

      const allPrs = await allPages<RawPr>(async (page) => {
        try {
          return await json<RawPr[]>(
            token,
            'GET',
            `/repos/${repo}/pulls?head=${encodeURIComponent(headQuery)}&state=all&per_page=${PAGE_SIZE}&page=${page}`,
          )
        } catch (error) {
          if (error instanceof GitHubApiError && error.status === 404) return []
          throw error
        }
      })

      const matching = allPrs.filter((pr) => pr.head.ref === branch)
      if (matching.length === 0) return null

      const openPrs = matching.filter((pr) => pr.state === 'open')
      const closedPrs = matching.filter((pr) => pr.state === 'closed')

      if (openPrs.length > 0) {
        const matchingOpen = openPrs.filter((pr) => pr.base.ref === input.expectedBase)
        if (matchingOpen.length === 1) {
          const first = matchingOpen[0]
          if (first) {
            return {
              number: first.number,
              url: first.html_url,
              headSha: first.head.sha,
              state: 'open',
              merged: false,
            }
          }
        }
        if (matchingOpen.length > 1) {
          const exactShaMatches = matchingOpen.filter(
            (pr) => pr.head.sha.toLowerCase() === input.candidateHeadSha.toLowerCase(),
          )
          if (exactShaMatches.length === 1) {
            const first = exactShaMatches[0]
            if (first) {
              return {
                number: first.number,
                url: first.html_url,
                headSha: first.head.sha,
                state: 'open',
                merged: false,
              }
            }
          }
          throw new AmbiguousPullRequestError(
            `Multiple open pull requests found for branch ${branch} targeting base ${input.expectedBase}`,
          )
        }
        const firstOpen = openPrs[0]
        if (firstOpen) {
          throw new PullRequestBaseMismatchError(
            `Open pull request #${firstOpen.number} targets base ${firstOpen.base.ref}, expected ${input.expectedBase}`,
          )
        }
      }

      if (closedPrs.length > 0) {
        const mergedPrs = closedPrs.filter(
          (pr) => pr.merged === true && pr.base.ref === input.expectedBase,
        )
        if (mergedPrs.length > 0) {
          for (const pr of mergedPrs) {
            const verification = await client
              .verifyMergedPullRequest({
                installationId: input.installationId,
                owner: input.owner,
                name: input.name,
                prNumber: pr.number,
                candidateHeadSha: input.candidateHeadSha,
                baseSha: pr.base.sha ?? '',
              })
              .catch((err: unknown) => {
                // Log the error so operators can distinguish a transient GitHub
                // API outage from a genuine unverified merge.  Only safe
                // metadata is included; no tokens, credentials, or raw headers.
                const errMsg =
                  err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)
                console.warn(
                  `[adamant] merge verification failed for PR #${pr.number} in ${input.owner}/${input.name}: ${errMsg}`,
                )
                return {
                  verified: false,
                  strategy: 'unknown' as const,
                  reason: 'verification_failed' as const,
                }
              })

            if (verification.verified) {
              return {
                number: pr.number,
                url: pr.html_url,
                headSha: pr.head.sha,
                state: 'closed',
                merged: true,
                mergeVerified: true,
              }
            }
          }

          const firstMerged = mergedPrs[0]
          if (firstMerged) {
            return {
              number: firstMerged.number,
              url: firstMerged.html_url,
              headSha: firstMerged.head.sha,
              state: 'closed',
              merged: true,
              mergeVerified: false,
              outcomeReason: 'merged_commit_unverified',
            }
          }
        }

        const unmergedClosed = closedPrs.filter(
          (pr) => !pr.merged && pr.base.ref === input.expectedBase,
        )
        const pr = unmergedClosed[0]
        if (pr) {
          const {
            closedById,
            closedByLogin,
            closedByType = null,
          } = await client.pullRequestClosedBy({
            installationId: input.installationId,
            owner: input.owner,
            name: input.name,
            prNumber: pr.number,
          })

          const validClosedById = parsePositiveIntId(closedById)
          const normalizedClosedByLogin =
            typeof closedByLogin === 'string' && closedByLogin.trim().length > 0
              ? closedByLogin.trim()
              : null

          if (validClosedById === null || normalizedClosedByLogin === null) {
            return {
              number: pr.number,
              url: pr.html_url,
              headSha: pr.head.sha,
              state: 'closed',
              merged: false,
              outcomeReason: 'pr_closed_unverified',
            }
          }

          const expectedIdentity = await resolveExpectedBotIdentity(input)
          if (expectedIdentity === null) {
            return {
              number: pr.number,
              url: pr.html_url,
              headSha: pr.head.sha,
              state: 'closed',
              merged: false,
              outcomeReason: 'pr_closed_unverified',
            }
          }

          const normalizedActorType =
            typeof closedByType === 'string' && closedByType.trim().length > 0
              ? closedByType.trim()
              : null
          const actorBotLogin = parseBotLogin(normalizedClosedByLogin)
          // When the expected bot login is known, require an exact case-insensitive
          // match (parseBotLogin normalises both sides). When it is null — meaning
          // the login could not be resolved from the app slug or the caller — the
          // numeric user-ID check (validClosedById === expectedIdentity.botUserId)
          // is the sole identity proof, so the login check is a no-op (true).
          // We do NOT accept arbitrary [bot] logins in that case; the numeric
          // match in the isBot guard already provides the exact-identity guarantee.
          const loginMatches =
            expectedIdentity.botLogin !== null ? actorBotLogin === expectedIdentity.botLogin : true
          const typeMatches = normalizedActorType === null || normalizedActorType === 'Bot'
          const isBot =
            validClosedById === expectedIdentity.botUserId && loginMatches && typeMatches

          if (isBot) {
            return {
              number: pr.number,
              url: pr.html_url,
              headSha: pr.head.sha,
              state: 'closed',
              merged: false,
              closedByMaintainer: false,
            }
          }

          return {
            number: pr.number,
            url: pr.html_url,
            headSha: pr.head.sha,
            state: 'closed',
            merged: false,
            closedByMaintainer: true,
          }
        }
      }

      return null
    },

    async pullRequestClosedBy({ installationId, owner, name, prNumber }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      try {
        const issue = await json<{
          closed_by?: { id?: unknown; login?: unknown; type?: unknown } | null
        }>(token, 'GET', `/repos/${repo}/issues/${prNumber}`)
        return {
          closedById: typeof issue.closed_by?.id === 'number' ? issue.closed_by.id : null,
          closedByLogin: typeof issue.closed_by?.login === 'string' ? issue.closed_by.login : null,
          closedByType: typeof issue.closed_by?.type === 'string' ? issue.closed_by.type : null,
        }
      } catch {
        return { closedById: null, closedByLogin: null, closedByType: null }
      }
    },

    async getCommit({ installationId, owner, name, ref }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      return await json<{
        sha: string
        parents: Array<{ sha: string }>
        tree: { sha: string }
        commit: {
          message: string
          author?: { name?: string; email?: string } | null
        }
        author?: { login?: string } | null
      }>(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(ref)}`)
    },

    async getPullRequest({ installationId, owner, name, prNumber }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      return await json<{
        number: number
        html_url: string
        state: string
        merged: boolean
        merged_at: string | null
        merge_commit_sha: string | null
        head: { ref: string; sha: string; repo: { full_name: string } | null }
        base: { ref: string; sha: string; repo: { full_name: string } | null }
      }>(token, 'GET', `/repos/${repo}/pulls/${prNumber}`)
    },

    async updatePullRequest({ installationId, owner, name, prNumber, title, body, state, base }) {
      const token = await client.installationToken(installationId)
      const repo = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
      const payload: Record<string, unknown> = {}
      if (title !== undefined) payload.title = title
      if (body !== undefined) payload.body = body
      if (state !== undefined) payload.state = state
      if (base !== undefined) payload.base = base

      const pr = await json<{ number: number; html_url: string }>(
        token,
        'PATCH',
        `/repos/${repo}/pulls/${prNumber}`,
        payload,
      )
      return { number: pr.number, url: pr.html_url }
    },

    async getOrCreatePullRequest(input) {
      const reconcileExistingPullRequest = async (
        existing: DisambiguatedPrResult,
      ): Promise<GetOrCreatePullRequestResult> => {
        if (existing.state === 'open') {
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: 'open',
            merged: false,
            created: false,
          }
        }
        if (existing.merged) {
          const verified = existing.mergeVerified === true
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: existing.state,
            created: false,
            merged: true,
            mergeVerified: verified,
            ...(existing.outcomeReason !== undefined
              ? { outcomeReason: existing.outcomeReason }
              : verified
                ? {}
                : { outcomeReason: 'merged_commit_unverified' }),
          }
        }
        if (existing.closedByMaintainer) {
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: existing.state,
            created: false,
            closedByMaintainer: true,
            ...(existing.outcomeReason !== undefined
              ? { outcomeReason: existing.outcomeReason }
              : {}),
          }
        }
        if (
          existing.outcomeReason === 'pr_closed_unverified' ||
          existing.closedByMaintainer !== false
        ) {
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: existing.state,
            created: false,
            outcomeReason: existing.outcomeReason ?? 'pr_closed_unverified',
          }
        }
        if (existing.outcomeReason) {
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: existing.state,
            created: false,
            closedByMaintainer: false,
            outcomeReason: existing.outcomeReason,
          }
        }
        if (existing.headSha.toLowerCase() === input.candidateHeadSha.toLowerCase()) {
          await client.updatePullRequest?.({
            installationId: input.installationId,
            owner: input.owner,
            name: input.name,
            prNumber: existing.number,
            state: 'open',
          })
          return {
            number: existing.number,
            url: existing.url,
            headSha: existing.headSha,
            state: 'open',
            created: false,
            reopened: true,
            closedByMaintainer: false,
          }
        }
        return {
          number: existing.number,
          url: existing.url,
          headSha: existing.headSha,
          state: 'closed',
          created: false,
          closedByMaintainer: false,
          outcomeReason: 'closed_pr_head_diverged',
        }
      }

      const findExisting = () =>
        client.findPullRequestByHead({
          installationId: input.installationId,
          owner: input.owner,
          name: input.name,
          head: input.head,
          expectedBase: input.base,
          candidateHeadSha: input.candidateHeadSha,
          ...(input.botUserId !== undefined ? { botUserId: input.botUserId } : {}),
          ...(input.botAppId !== undefined ? { botAppId: input.botAppId } : {}),
          ...(input.botLogin !== undefined ? { botLogin: input.botLogin } : {}),
        })

      const existing = await findExisting()
      if (existing) {
        return await reconcileExistingPullRequest(existing)
      }

      try {
        const created = await client.createPullRequest({
          installationId: input.installationId,
          owner: input.owner,
          name: input.name,
          head: input.head,
          base: input.base,
          title: input.title,
          body: input.body,
        })
        return {
          number: created.number,
          url: created.url,
          headSha: input.candidateHeadSha,
          state: 'open',
          created: true,
        }
      } catch (error) {
        const is422 = error instanceof GitHubApiError && error.status === 422
        const isTimeout =
          (error instanceof Error && error.name === 'TimeoutError') ||
          (error instanceof Error && error.message.toLowerCase().includes('timeout'))
        if (is422 || isTimeout) {
          const fallback = await findExisting()
          if (fallback) {
            return await reconcileExistingPullRequest(fallback)
          }
        }
        throw error
      }
    },

    async verifyStandardMergeCommit(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`

      const pr = await json<{
        merged?: boolean
        merged_at?: string | null
        merge_commit_sha?: string | null
      }>(token, 'GET', `/repos/${repo}/pulls/${input.prNumber}`)

      if (!pr.merged || !pr.merged_at) {
        return { verified: false, strategy: 'merge', reason: 'pr_not_merged' }
      }
      if (!pr.merge_commit_sha) {
        return { verified: false, strategy: 'merge', reason: 'merge_commit_evidence_unavailable' }
      }

      let commit: { sha: string; parents: Array<{ sha: string }> }
      try {
        commit = await json<{
          sha: string
          parents: Array<{ sha: string }>
        }>(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(pr.merge_commit_sha)}`)
      } catch {
        return { verified: false, strategy: 'merge', reason: 'merge_commit_evidence_unavailable' }
      }

      if (commit.parents.length !== 2) {
        return { verified: false, strategy: 'merge', reason: 'not_a_two_parent_merge' }
      }

      const parent0 = commit.parents[0]
      const parent1 = commit.parents[1]
      if (!parent0 || !parent1) {
        return { verified: false, strategy: 'merge', reason: 'not_a_two_parent_merge' }
      }

      const p1 = parent0.sha.toLowerCase()
      const p2 = parent1.sha.toLowerCase()
      const cand = input.candidateHeadSha.toLowerCase()

      if (p1 === cand && p2 !== cand) {
        return { verified: false, strategy: 'merge', reason: 'inverted_parent_order' }
      }

      if (p2 === cand) {
        return { verified: true, strategy: 'merge' }
      }

      if (input.verifiedCommitShas && input.verifiedCommitShas.length > 0) {
        try {
          const comp = await json<{ commits?: Array<{ sha: string }> }>(
            token,
            'GET',
            `/repos/${repo}/compare/${cand}...${p2}`,
          )
          const intermediateShas = (comp.commits ?? []).map((c) => c.sha.toLowerCase())
          const verifiedShas = input.verifiedCommitShas.map((s) => s.toLowerCase())
          const allVerified = intermediateShas.every((sha) => verifiedShas.includes(sha))
          if (intermediateShas.length > 0 && allVerified) {
            return { verified: true, strategy: 'merge' }
          }
        } catch {
          // compare failed
        }
      }

      return { verified: false, strategy: 'merge', reason: 'merged_head_has_untested_commits' }
    },

    async verifySquashMerge(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`

      const pr = await json<{
        merged?: boolean
        merged_at?: string | null
        merge_commit_sha?: string | null
      }>(token, 'GET', `/repos/${repo}/pulls/${input.prNumber}`)

      if (!pr.merged || !pr.merged_at) {
        return { verified: false, strategy: 'squash', reason: 'pr_not_merged' }
      }
      if (!pr.merge_commit_sha) {
        return { verified: false, strategy: 'squash', reason: 'merge_commit_evidence_unavailable' }
      }

      let commit: {
        sha: string
        parents: Array<{ sha: string }>
        commit: { message: string }
        tree?: { sha?: string }
      }
      try {
        commit = await json<{
          sha: string
          parents: Array<{ sha: string }>
          commit: { message: string }
          tree?: { sha?: string }
        }>(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(pr.merge_commit_sha)}`)
      } catch {
        return { verified: false, strategy: 'squash', reason: 'merge_commit_evidence_unavailable' }
      }

      if (commit.parents.length !== 1) {
        return { verified: false, strategy: 'squash', reason: 'not_a_single_parent_commit' }
      }

      const parent0 = commit.parents[0]
      if (!parent0) {
        return { verified: false, strategy: 'squash', reason: 'not_a_single_parent_commit' }
      }
      const p1 = parent0.sha
      if (!commit.commit.message.includes(`(#${input.prNumber})`)) {
        return {
          verified: false,
          strategy: 'squash',
          reason: 'squash_commit_message_missing_pr_ref',
        }
      }

      if (input.candidateDiff) {
        try {
          const comp = await json<{
            files?: Array<{ filename: string; patch?: string; status: string }>
          }>(token, 'GET', `/repos/${repo}/compare/${p1}...${commit.sha}`)

          const diffCombined = (comp.files ?? []).map((f) => f.patch ?? '').join('\n')
          if (diffCombined.trim() !== input.candidateDiff.trim()) {
            return { verified: false, strategy: 'squash', reason: 'squash_diff_mismatch' }
          }
        } catch {
          return { verified: false, strategy: 'squash', reason: 'compare_evidence_unavailable' }
        }
      }

      // A squash commit's message names the PR even when the tip is not the tested
      // candidate. The trees have to match; a missing candidate fails closed.
      const candidateHeadSha = input.candidateHeadSha.trim()
      if (candidateHeadSha.length === 0) {
        return { verified: false, strategy: 'squash', reason: 'candidate_head_missing' }
      }
      const mergeTree = commit.tree?.sha ?? ''
      let candidateTree: string
      try {
        const candidate = await json<{ tree?: { sha?: string } }>(
          token,
          'GET',
          `/repos/${repo}/commits/${encodeURIComponent(candidateHeadSha)}`,
        )
        candidateTree = candidate.tree?.sha ?? ''
      } catch {
        return { verified: false, strategy: 'squash', reason: 'compare_evidence_unavailable' }
      }
      if (mergeTree.length === 0 || mergeTree.toLowerCase() !== candidateTree.toLowerCase()) {
        return { verified: false, strategy: 'squash', reason: 'squash_tree_mismatch' }
      }

      return { verified: true, strategy: 'squash' }
    },

    async verifyRebaseMerge(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`

      const pr = await json<{
        merged?: boolean
        merged_at?: string | null
        merge_commit_sha?: string | null
      }>(token, 'GET', `/repos/${repo}/pulls/${input.prNumber}`)

      if (!pr.merged || !pr.merged_at) {
        return { verified: false, strategy: 'rebase', reason: 'pr_not_merged' }
      }
      if (!pr.merge_commit_sha) {
        return { verified: false, strategy: 'rebase', reason: 'merge_commit_evidence_unavailable' }
      }

      const tipSha = pr.merge_commit_sha
      const k = input.candidateCommits.length
      if (k === 0) {
        return { verified: false, strategy: 'rebase', reason: 'no_candidate_commits_provided' }
      }

      const rebasedCommits: Array<{ sha: string; treeSha: string; parentSha: string }> = []
      let currentSha = tipSha

      for (let i = 0; i < k; i++) {
        try {
          const c = await json<{
            sha: string
            parents: Array<{ sha: string }>
            tree: { sha: string }
          }>(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(currentSha)}`)

          if (c.parents.length !== 1) {
            return {
              verified: false,
              strategy: 'rebase',
              reason: 'rebase_commit_parent_count_invalid',
            }
          }

          const parent0 = c.parents[0]
          if (!parent0) {
            return {
              verified: false,
              strategy: 'rebase',
              reason: 'rebase_commit_parent_count_invalid',
            }
          }
          rebasedCommits.unshift({
            sha: c.sha,
            treeSha: c.tree.sha,
            parentSha: parent0.sha,
          })
          currentSha = parent0.sha
        } catch {
          return {
            verified: false,
            strategy: 'rebase',
            reason: 'merge_commit_evidence_unavailable',
          }
        }
      }

      const firstCommit = rebasedCommits[0]
      if (!firstCommit) {
        return {
          verified: false,
          strategy: 'rebase',
          reason: 'rebase_commit_parent_count_invalid',
        }
      }
      const pBase = firstCommit.parentSha
      if (pBase.toLowerCase() !== input.baseSha.toLowerCase()) {
        return { verified: false, strategy: 'rebase', reason: 'rebase_diverged_base_moved' }
      }

      if (rebasedCommits.length !== k) {
        return { verified: false, strategy: 'rebase', reason: 'rebase_commit_count_mismatch' }
      }

      for (let i = 0; i < k; i++) {
        const rebasedCommit = rebasedCommits[i]
        const candidateCommit = input.candidateCommits[i]
        if (!rebasedCommit || !candidateCommit) {
          return { verified: false, strategy: 'rebase', reason: 'rebase_commit_count_mismatch' }
        }
        const rebasedTree = rebasedCommit.treeSha.toLowerCase()
        const candidateTree = candidateCommit.treeSha.toLowerCase()
        if (rebasedTree !== candidateTree) {
          return {
            verified: false,
            strategy: 'rebase',
            reason: 'rebase_intermediate_tree_mismatch',
          }
        }
      }

      return { verified: true, strategy: 'rebase' }
    },

    async verifyMergedPullRequest(input) {
      const token = await client.installationToken(input.installationId)
      const repo = `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.name)}`

      const pr = await json<{
        merged?: boolean
        merged_at?: string | null
        merge_commit_sha?: string | null
      }>(token, 'GET', `/repos/${repo}/pulls/${input.prNumber}`)

      if (!pr.merged || !pr.merged_at) {
        return { verified: false, strategy: 'unknown', reason: 'pr_not_merged' }
      }
      if (!pr.merge_commit_sha) {
        return { verified: false, strategy: 'unknown', reason: 'merge_commit_evidence_unavailable' }
      }

      let commit: { parents: Array<{ sha: string }> }
      try {
        commit = await json<{ parents: Array<{ sha: string }> }>(
          token,
          'GET',
          `/repos/${repo}/commits/${encodeURIComponent(pr.merge_commit_sha)}`,
        )
      } catch {
        return { verified: false, strategy: 'unknown', reason: 'merge_commit_evidence_unavailable' }
      }

      if (commit.parents.length === 2) {
        return client.verifyStandardMergeCommit(input)
      }

      if (commit.parents.length === 1) {
        if (input.candidateCommits && input.candidateCommits.length > 0) {
          const rebaseResult = await client.verifyRebaseMerge({
            installationId: input.installationId,
            owner: input.owner,
            name: input.name,
            prNumber: input.prNumber,
            candidateHeadSha: input.candidateHeadSha,
            baseSha: input.baseSha,
            candidateCommits: input.candidateCommits,
          })
          if (
            rebaseResult.verified ||
            rebaseResult.reason === 'rebase_intermediate_tree_mismatch' ||
            rebaseResult.reason === 'rebase_diverged_base_moved'
          ) {
            return rebaseResult
          }
        }
        return client.verifySquashMerge(input)
      }

      return { verified: false, strategy: 'unknown', reason: 'unexpected_parent_count' }
    },
  }

  return client
}

/** Worker-only. Returns null when the App is not configured, so callers fail closed. */
export function readGitHubAppConfig(env = process.env): GitHubAppConfig | null {
  const appId = env.GITHUB_APP_ID
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, '\n')
  const appSlug = env.GITHUB_APP_SLUG?.trim()
  const botUserId = env.GITHUB_APP_BOT_USER_ID?.trim()

  if (!appId || !privateKey) return null

  return {
    appId,
    privateKey,
    ...(env.GITHUB_API_URL ? { apiBaseUrl: env.GITHUB_API_URL } : {}),
    ...(appSlug ? { appSlug } : {}),
    ...(botUserId ? { botUserId } : {}),
  }
}
