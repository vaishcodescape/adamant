import {
  HealModelCatalogSchema,
  RepositoryHealStatusListSchema,
  RepositoryHealStatusSchema,
  type RepositoryHealSettings,
} from '../../../../packages/contract/src/heal-settings.ts'
import {
  ConflictResolutionListSchema,
  ConflictResolutionSchema,
  ConflictSettingsStatusSchema,
} from '../../../../packages/contract/src/conflicts.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { BrowserWindow, shell } from 'electron'
import {
  IpcChannel,
  externalUrl,
  type ActivityMessage,
  type ApiHealth,
  type ApiRunDetail,
  type AuthStatus,
  type ConflictResolution,
  type ConflictSettings,
  type ConflictSettingsStatus,
  type CreateRunRequest,
  type DesktopSecurityFinding,
  type EscalateRunRequest,
  type GithubInstall,
  type GithubInstallationStatus,
  type HitlDecisionRequest,
  type HitlDecisionResult,
  type Repository,
  type RepositoryVulnerabilities,
  type ResolveConflictRequest,
  type RunControlRequest,
  type RunListPage,
  type RunListQuery,
  type RunSummary,
  type UserSettings,
} from '@adamant/desktop-contract'
import {
  codeForStatus,
  publicMessage,
  PublicError,
  PUBLIC_ERROR_MESSAGES,
  scrubEndpoints,
  type PublicErrorCode,
} from '../../../../packages/contract/src/errors.ts'
import { parseSse, resolveApiUrl } from './api-url.mjs'
import {
  AVATAR_MAX_BYTES,
  avatarDataUrl,
  githubAvatarUrl,
  githubLogin,
  isAvatarHost,
} from './avatar.mjs'
import { dropUnknownProviders } from './heal-catalog.mjs'
import { createRequestGuard } from './request-guard.mjs'
import { clearToken, loadToken, saveToken } from './session-store'
import * as parse from './validate.mjs'

const REQUEST_TIMEOUT_MS = 15_000
/** The API keeps a terminal login open for 15 minutes (OAUTH_STATE_MAX_AGE_SECONDS). */
const SIGN_IN_TIMEOUT_MS = 15 * 60_000
const POLL_INTERVAL_MS = 2_000
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/**
 * A failed API call, said for the person using the app. The server's address, its routes and
 * how to start it go to the log; the message only says what happened and what to do.
 */
class ApiError extends PublicError {
  constructor(code: PublicErrorCode, status: number, message?: string) {
    super(code, message, { status })
  }
}

let apiUrlError = false
const apiUrl = (() => {
  try {
    return resolveApiUrl(process.env.ADAMANT_API_URL)
  } catch (error) {
    apiUrlError = true
    console.error(
      '[api] ADAMANT_API_URL is not usable:',
      error instanceof Error ? error.message : error,
    )
    return 'invalid'
  }
})()

const UNREACHABLE_LOG_INTERVAL_MS = 60_000
let unreachableLoggedAt = 0
/** Once a minute at most: the app polls the API, and every poll fails the same way. */
function logUnreachable(error: unknown): void {
  if (Date.now() - unreachableLoggedAt < UNREACHABLE_LOG_INTERVAL_MS) return
  unreachableLoggedAt = Date.now()
  console.warn(
    `[api] ${apiUrl} did not answer (${error instanceof Error ? error.message : String(error)}). In development, \`pnpm dev\` starts it; ADAMANT_API_URL points the app elsewhere.`,
  )
}

/** What a failed reply says: the server's own words below 500, a reference above it. */
function replyError(status: number, body: unknown): ApiError {
  const code = codeForStatus(status)
  if (status >= 500) {
    const reference = parse.apiErrorReference(body)
    console.error(`[api] answered ${status}${reference ? ` (reference ${reference})` : ''}`)
    return new ApiError(
      code,
      status,
      reference ? `${PUBLIC_ERROR_MESSAGES[code]} (Reference ${reference}.)` : undefined,
    )
  }
  const said = parse.apiErrorMessage(body)
  return new ApiError(code, status, said ? scrubEndpoints(said) : undefined)
}

let status: AuthStatus = { state: 'signed-out', apiUrl }
let pendingLogin: { id: string; abort: AbortController } | null = null
let sessionVersion = 0

function broadcast(next: AuthStatus) {
  status = next
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(IpcChannel.AuthChanged, next)
  }
}

/**
 * One guard for every call: identical reads in flight share one request, only a few run at once,
 * and a server that stopped answering is left alone for a growing while instead of being asked
 * again by every poll and every window.
 */
const guard = createRequestGuard()
const isOutage = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'timeout' || error.code === 'unreachable' || error.code === 'unavailable')

async function request(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  options: { auth?: boolean } = { auth: true },
): Promise<{ status: number; body: unknown }> {
  const isRead = (init.method ?? 'GET') === 'GET' && init.body === undefined
  if (!options.auth)
    return guard.run(isRead ? `anon ${path}` : null, () => send(path, init, null), isOutage)

  const version = sessionVersion
  const expired = () =>
    new ApiError('unauthorized', 401, 'Sign in to load your heals and repositories.')
  const token = await loadToken()
  if (!token || version !== sessionVersion) throw expired()

  return guard.run(
    isRead ? `auth ${version} ${path}` : null,
    async () => {
      if (version !== sessionVersion) throw expired()
      try {
        const result = await send(path, init, token)
        if (version !== sessionVersion) throw expired()
        return result
      } catch (error) {
        if (version !== sessionVersion) throw expired()
        if (error instanceof ApiError && error.status === 401) {
          sessionVersion++
          void clearToken().catch(logSessionStorageError)
          if (!pendingLogin) {
            broadcast({ state: 'signed-out', apiUrl, error: 'Your session ended. Sign in again.' })
          }
        }
        throw error
      }
    },
    isOutage,
  )
}

async function send(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> },
  token: string | null,
): Promise<{ status: number; body: unknown }> {
  if (apiUrlError) throw new ApiError('misconfigured', 0)

  const headers: Record<string, string> = { Accept: 'application/json', ...init.headers }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  if (token !== null) headers.Authorization = `Bearer ${token}`

  let response: Response
  try {
    response = await fetch(new URL(path, apiUrl), {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    })
  } catch (error) {
    logUnreachable(error)
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    throw new ApiError(timedOut ? 'timeout' : 'unreachable', 0)
  }

  const body: unknown = await response.json().catch(() => null)

  if (!response.ok && response.status !== 202) throw replyError(response.status, body)
  return { status: response.status, body }
}

async function refreshUser(): Promise<AuthStatus> {
  try {
    const { body } = await request('/auth/me')
    return { state: 'signed-in', apiUrl, user: parse.user(body) }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { state: 'signed-out', apiUrl }
    }
    return {
      state: 'signed-out',
      apiUrl,
      error: publicMessage(error, 'Could not load your account.'),
    }
  }
}

export async function getAuthStatus(): Promise<AuthStatus> {
  if (pendingLogin || status.state === 'signed-in') return status
  const version = sessionVersion
  if (!(await loadToken())) return status
  if (pendingLogin || version !== sessionVersion) return status
  const refreshed = await refreshUser()
  if (!pendingLogin && version === sessionVersion) status = refreshed
  return status
}

function logSessionStorageError(): void {
  console.warn('[api] Could not update the stored session.')
}

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal })

async function pollForToken(login: parse.CliLoginStart, signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS, signal)
    let reply: { status: number; body: unknown }
    try {
      reply = await request(
        '/auth/github/cli/token',
        { method: 'POST', body: { loginId: login.loginId, pollSecret: login.pollSecret } },
        { auth: false },
      )
    } catch (error) {
      // A blip (offline, timeout, 429, 5xx) while the person approves must not end the sign-in.
      const code = error instanceof ApiError ? error.status : null
      if (code !== null && (code === 0 || code === 429 || code >= 500)) continue
      throw error
    }
    const { status: code, body } = reply
    if (code === 202 || parse.isPending(body)) continue
    const token = parse.sessionToken(body)
    if (token) return token
    throw new parse.BadResponseError('sign-in token')
  }
  throw new Error('Sign-in timed out. Start it again.')
}

/**
 * GitHub sign-in through the API's terminal flow: the API returns a short code,
 * the system browser does the OAuth dance and asks the person to confirm that
 * code, and main polls until the API hands it a session token. The desktop
 * app never sees the GitHub password or the OAuth code.
 */
export async function startGithubSignIn(): Promise<AuthStatus> {
  cancelSignIn()
  const id = randomUUID()
  const abort = new AbortController()
  pendingLogin = { id, abort }
  let login: parse.CliLoginStart
  try {
    const { body } = await request('/auth/github/cli/start', { method: 'POST' }, { auth: false })
    if (abort.signal.aborted) return status
    login = parse.cliLoginStart(body)
  } catch (error) {
    if (abort.signal.aborted) return status
    pendingLogin = null
    throw error
  }
  const verificationUrl = externalUrl(new URL(login.beginPath, apiUrl).href)
  if (!verificationUrl) {
    pendingLogin = null
    throw new parse.BadResponseError('sign-in link')
  }
  broadcast({ state: 'pending', apiUrl, userCode: login.userCode, verificationUrl })
  try {
    await shell.openExternal(verificationUrl)
  } catch (error) {
    if (abort.signal.aborted) return status
    pendingLogin = null
    broadcast({ state: 'signed-out', apiUrl, error: 'Could not open your browser to sign in.' })
    throw error
  }

  void pollForToken(login, abort.signal)
    .then(async (token) => {
      if (pendingLogin?.id !== id) return
      const { body } = await guard.run(null, () => send('/auth/me', {}, token), isOutage)
      const user = parse.user(body)
      if (pendingLogin?.id !== id) return
      sessionVersion++
      pendingLogin = null
      void saveToken(token).catch(logSessionStorageError)
      broadcast({ state: 'signed-in', apiUrl, user })
    })
    .catch((error: unknown) => {
      if (pendingLogin?.id !== id) return
      pendingLogin = null
      const message = error instanceof Error ? error.message : 'Sign-in failed.'
      broadcast({ state: 'signed-out', apiUrl, error: message })
    })

  return status
}

export function cancelSignIn(): AuthStatus {
  if (pendingLogin) {
    pendingLogin.abort.abort()
    pendingLogin = null
    status = { state: 'signed-out', apiUrl }
  }
  return status
}

const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i

/** Deletes the signed-in account once the GitHub username matches, then drops the local session. */
export async function deleteAccount(githubLoginInput: unknown): Promise<AuthStatus> {
  if (typeof githubLoginInput !== 'string' || !GITHUB_LOGIN.test(githubLoginInput.trim())) {
    throw new PublicError('invalid', 'Type your GitHub username to delete this account.')
  }
  const token = await loadToken()
  if (!token) throw new PublicError('unauthorized', 'Sign in again before deleting this account.')
  await guard.run(
    null,
    () =>
      send('/auth/me', { method: 'DELETE', body: { githubLogin: githubLoginInput.trim() } }, token),
    isOutage,
  )
  cancelSignIn()
  sessionVersion++
  await clearToken().catch(() => {
    logSessionStorageError()
  })
  broadcast({ state: 'signed-out', apiUrl })
  return status
}

export async function signOut(): Promise<AuthStatus> {
  cancelSignIn()
  sessionVersion++
  const cleared = clearToken().catch(() => {
    logSessionStorageError()
    return null
  })
  broadcast({ state: 'signed-out', apiUrl })
  const token = await cleared
  if (token) {
    // Revoke the old token even if a new sign-in takes place while the API call is queued.
    await guard
      .run(null, () => send('/auth/logout', { method: 'POST' }, token), isOutage)
      .catch(() => undefined)
  }
  return status
}

const AVATAR_TIMEOUT_MS = 5_000
/** One fetch per account for the life of the process; a miss is remembered too. */
const avatars = new Map<string, string | null>()

/**
 * The signed-in account's GitHub avatar as a `data:` URL, or null: not signed in, not a GitHub
 * account, offline, or anything that is not a small image from GitHub.
 */
export async function getAvatar(): Promise<string | null> {
  if (status.state !== 'signed-in') return null
  const { user } = status
  if (!user.providers.includes('github')) return null
  const cached = avatars.get(user.id)
  if (cached !== undefined) return cached
  const login = githubLogin(user.username)
  const url = login === null ? null : githubAvatarUrl(login, 96)
  if (url === null) return null
  let avatar: string | null = null
  try {
    const response = await fetch(url, {
      headers: { Accept: 'image/*' },
      signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS),
    })
    const length = Number(response.headers.get('content-length') ?? 0)
    if (response.ok && isAvatarHost(response.url) && length <= AVATAR_MAX_BYTES) {
      avatar = avatarDataUrl(
        response.headers.get('content-type'),
        new Uint8Array(await response.arrayBuffer()),
      )
    }
  } catch {
    // Offline or blocked: not remembered, so the next ask tries again.
    return null
  }
  avatars.set(user.id, avatar)
  return avatar
}

/** GET /health, unauthenticated: the Connection panel and the status bar's API reading. */
export async function checkHealth(): Promise<ApiHealth> {
  const checkedAt = new Date().toISOString()
  const started = performance.now()
  try {
    await request('/health', {}, { auth: false })
    return { ok: true, latencyMs: Math.round(performance.now() - started), error: null, checkedAt }
  } catch (error) {
    return {
      ok: false,
      latencyMs: null,
      error: error instanceof Error ? error.message : 'The API did not answer.',
      checkedAt,
    }
  }
}

export async function listRuns(): Promise<RunSummary[]> {
  return parse.runList((await request('/runs')).body)
}

export async function listRunsPage(query?: RunListQuery): Promise<RunListPage> {
  const params = new URLSearchParams()
  params.set('includeMeta', '1')
  if (query?.status && query.status.length > 0) params.set('status', query.status.join(','))
  if (query?.repositoryId) params.set('repositoryId', query.repositoryId)
  if (query?.q) params.set('q', query.q)
  if (query?.from) params.set('from', query.from)
  if (query?.to) params.set('to', query.to)
  if (query?.limit !== undefined) params.set('limit', String(query.limit))
  if (query?.offset !== undefined) params.set('offset', String(query.offset))
  return parse.runListPage((await request(`/runs?${params.toString()}`)).body)
}

export async function getRun(id: string): Promise<ApiRunDetail> {
  return parse.runDetail((await request(`/runs/${encodeURIComponent(id)}`)).body)
}

/** Stops a queued or running heal. A heal that already finished is returned as it is. */
export async function stopRun(id: string, options?: RunControlRequest): Promise<RunSummary> {
  const hasBody = options?.expectedVersion !== undefined || options?.reason !== undefined
  const { body } = await request(`/runs/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
    ...(hasBody ? { body: options } : {}),
  })
  return parse.createdRun(body)
}

/** Resumes a stopped or failed heal as the same run. Any other heal is returned as it is. */
export async function resumeRun(id: string, options?: RunControlRequest): Promise<RunSummary> {
  const hasBody = options?.expectedVersion !== undefined || options?.reason !== undefined
  const { body } = await request(`/runs/${encodeURIComponent(id)}/resume`, {
    method: 'POST',
    ...(hasBody ? { body: options } : {}),
  })
  return parse.createdRun(body)
}

/** Escalates an active or waiting run to `awaiting_hitl` with a maintainer reason. */
export async function escalateRun(id: string, input: EscalateRunRequest): Promise<RunSummary> {
  const { body } = await request(`/runs/${encodeURIComponent(id)}/escalate`, {
    method: 'POST',
    body: input,
  })
  return parse.createdRun(body)
}

/** Records an authorized HITL decision (`approve`, `request_changes`, `abort`). */
export async function hitlDecision(
  id: string,
  input: HitlDecisionRequest,
): Promise<HitlDecisionResult> {
  const { expectedVersion, ...payload } = input
  const { body } = await request(`/runs/${encodeURIComponent(id)}/hitl`, {
    method: 'POST',
    ...(expectedVersion !== undefined ? { headers: { 'If-Match': String(expectedVersion) } } : {}),
    body: payload,
  })
  return parse.hitlDecisionResult(body)
}

export async function createRun(input: CreateRunRequest): Promise<RunSummary> {
  if (!COMMIT_SHA.test(input.sourceSha)) {
    throw new Error('sourceSha must be a full 40-character commit SHA')
  }
  const { body } = await request('/runs', {
    method: 'POST',
    headers: { 'Idempotency-Key': `desktop-${randomUUID()}` },
    body: input,
  })
  return parse.createdRun(body)
}

/** Publishes a candidate patch from a local interactive healing run to the VPS API. */
export async function publishLocalRun(
  id: string,
  input: { patch: string; candidateHash: string; diagnosis?: string; plan?: string },
): Promise<RunSummary> {
  const { body } = await request(`/runs/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
    body: input,
  })
  return parse.createdRun(body)
}

/** Ingests unprivileged audit events from a local interactive healing run into the VPS audit trail. */
/** Records that a local heal's failure is a deploy. A run that is not local `ci` is left as it is. */
export async function setLocalRunKind(id: string): Promise<void> {
  await request(`/runs/${encodeURIComponent(id)}/kind`, {
    method: 'POST',
    body: { kind: 'cd' },
  })
}

export async function ingestRunEvents(
  id: string,
  events: readonly { eventType: string; payload: Record<string, unknown> }[],
): Promise<{ ingested: number }> {
  const { body } = await request(`/runs/${encodeURIComponent(id)}/events`, {
    method: 'POST',
    body: { events },
  })
  const rec = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  return { ingested: typeof rec.ingested === 'number' ? rec.ingested : events.length }
}

export async function listRepositories(): Promise<Repository[]> {
  return parse.repositoryList((await request('/github/repositories')).body)
}

export async function getRepositoryVulnerabilities(
  repositoryId: string,
): Promise<RepositoryVulnerabilities> {
  const { body } = await request(
    `/repositories/${encodeURIComponent(repositoryId)}/vulnerabilities`,
  )
  const record = body as { findings?: unknown; scan?: unknown }
  const findings = Array.isArray(record.findings)
    ? (record.findings as DesktopSecurityFinding[])
    : []
  const scan = record.scan
  const status =
    scan !== null && typeof scan === 'object' && 'status' in scan && typeof scan.status === 'string'
      ? scan.status
      : null
  const known =
    status === 'queued' ||
    status === 'running' ||
    status === 'complete' ||
    status === 'incomplete' ||
    status === 'skipped'
  return {
    findings,
    scan:
      known && scan !== null && typeof scan === 'object'
        ? {
            status,
            scannedSha:
              'scannedSha' in scan && typeof scan.scannedSha === 'string' ? scan.scannedSha : null,
            finishedAt:
              'finishedAt' in scan && typeof scan.finishedAt === 'string' ? scan.finishedAt : null,
            error: 'error' in scan && typeof scan.error === 'string' ? scan.error : null,
          }
        : null,
  }
}

export async function scanRepositoryVulnerabilities(repositoryId: string): Promise<void> {
  await request(`/repositories/${encodeURIComponent(repositoryId)}/vulnerabilities/scan`, {
    method: 'POST',
  })
}

export async function fixRepositoryVulnerability(
  repositoryId: string,
  findingId: string,
): Promise<{ runId: string; status: string }> {
  const { body } = await request(
    `/repositories/${encodeURIComponent(repositoryId)}/vulnerabilities/${encodeURIComponent(findingId)}/fix`,
    { method: 'POST' },
  )
  return body as { runId: string; status: string }
}

const repositoryPath = (repositoryId: string, rest: string) =>
  `/repositories/${encodeURIComponent(repositoryId)}/${rest}`

export async function getRepositoryConflicts(repositoryId: string): Promise<ConflictResolution[]> {
  const { body } = await request(repositoryPath(repositoryId, 'conflicts'))
  return ConflictResolutionListSchema.parse(body).conflicts
}

/** 202 with the new request, or 200 with the one already waiting for these branches. */
export async function resolveRepositoryConflict(
  repositoryId: string,
  input: ResolveConflictRequest,
): Promise<ConflictResolution> {
  const { body } = await request(repositoryPath(repositoryId, 'conflicts/resolve'), {
    method: 'POST',
    body: input,
  })
  return ConflictResolutionSchema.parse(body)
}

export async function getRepositoryConflictSettings(
  repositoryId: string,
): Promise<ConflictSettingsStatus> {
  const { body } = await request(repositoryPath(repositoryId, 'conflicts/settings'))
  return ConflictSettingsStatusSchema.parse(body)
}

export async function setRepositoryConflictSettings(
  repositoryId: string,
  settings: ConflictSettings,
): Promise<ConflictSettingsStatus> {
  const { body } = await request(repositoryPath(repositoryId, 'conflicts/settings'), {
    method: 'PUT',
    body: settings,
  })
  return ConflictSettingsStatusSchema.parse(body)
}

/**
 * Whether the GitHub App can be installed from here (GET /github/install). An API with no App
 * configured answers 503, and an API that cannot be reached answers nothing: both are what the
 * Repositories page shows beside a disabled button, so they come back as a reason and the call
 * does not reject.
 */
export async function getGithubInstall(): Promise<GithubInstall> {
  try {
    const { appSlug } = parse.githubInstallUrl((await request('/github/install')).body)
    return { available: true, appSlug, reason: null }
  } catch (error) {
    return {
      available: false,
      appSlug: null,
      reason: publicMessage(error, 'The GitHub App is not available.'),
    }
  }
}

/**
 * Opens the GitHub App's install page in the browser. The URL is asked for again here and never
 * taken from the renderer, and `githubInstallUrl` lets only the GitHub Apps shape through, so
 * nothing but `https://github.com/apps/<slug>/installations/new` is handed to the system.
 */
export async function openGithubInstall(): Promise<void> {
  const { url } = parse.githubInstallUrl((await request('/github/install')).body)
  await shell.openExternal(url)
}

/**
 * Whether the GitHub App is installed on one repository (GET /github/installations/status).
 * The API answers 404 for "not installed yet", and asks the worker to re-read installations
 * from GitHub when it does, so a check from here also recovers a lost install webhook.
 */
export async function getGithubInstallationStatus(
  owner: string,
  name: string,
): Promise<GithubInstallationStatus | null> {
  const query = new URLSearchParams({ owner, name })
  try {
    const { body } = await request(`/github/installations/status?${query.toString()}`)
    return parse.installationStatus(body)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

export async function getSettings(): Promise<UserSettings> {
  return parse.settings((await request('/settings')).body)
}

export async function setAutoMerge(autoMerge: boolean): Promise<UserSettings> {
  return parse.settings((await request('/settings', { method: 'PUT', body: { autoMerge } })).body)
}

/**
 * The Cursor API key the Providers settings run on, kept by the API too so the heals the worker
 * runs for this user can use Cursor. The answer never carries the key back.
 */
export async function saveCursorKey(apiKey: string): Promise<void> {
  await request('/providers/cursor', { method: 'PUT', body: { apiKey } })
}

export async function removeCursorKey(): Promise<void> {
  await request('/providers/cursor', { method: 'DELETE' })
}

/** The Codex ChatGPT login the worker uses for this user. The refresh token is never sent. */
export async function saveCodexLogin(login: {
  accessToken: string
  accountId: string
  model?: string
}): Promise<void> {
  await request('/providers/codex', { method: 'PUT', body: login })
}

export async function removeCodexLogin(): Promise<void> {
  await request('/providers/codex', { method: 'DELETE' })
}

/** The Claude setup token the worker uses for this user. The token is not read back. */
export async function saveClaudeToken(token: string): Promise<void> {
  await request('/providers/claude', { method: 'PUT', body: { token } })
}

export async function removeClaudeToken(): Promise<void> {
  await request('/providers/claude', { method: 'DELETE' })
}

/** Each live relay's way to drop its connection and dial again at once. */
const activityReconnects = new Set<() => void>()

/**
 * Drops every activity stream's connection and reconnects it now. After the computer sleeps, a
 * stream's TCP connection can be left half open: no data and no close, so its read waits
 * forever and the window stops hearing about heals. Main calls this on wake; the API replays
 * what was missed from the Last-Event-ID each stream kept.
 */
export function reconnectActivityStreams(): void {
  for (const reconnect of activityReconnects) reconnect()
}

/**
 * Relays GET /activity to one window. Reconnects after a dropped stream with
 * Last-Event-ID so the API replays only what was missed.
 */
export function relayActivity(
  send: (message: ActivityMessage) => void,
  isAlive: () => boolean,
): () => void {
  const abort = new AbortController()
  let lastEventId: string | null = null
  // The current connection, apart from the relay itself: a reconnect ends one, a stop both.
  let connection: AbortController | null = null
  let backoff: AbortController | null = null
  let reconnecting = false
  const reconnect = (): void => {
    reconnecting = true
    connection?.abort()
    backoff?.abort()
  }
  activityReconnects.add(reconnect)

  const run = async () => {
    while (!abort.signal.aborted && isAlive()) {
      connection = new AbortController()
      const signal = AbortSignal.any([abort.signal, connection.signal])
      try {
        const token = await loadToken()
        if (!token) return
        const response = await fetch(new URL('/activity', apiUrl), {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
            ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
          },
          signal,
        })
        if (!response.ok || !response.body) throw new Error(`activity ${response.status}`)

        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          const { frames, rest } = parseSse(buffer + (value ?? ''), done)
          buffer = rest
          for (const frame of frames) {
            if (frame.id) lastEventId = frame.id
            let data: Record<string, unknown> = {}
            try {
              const parsed: unknown = JSON.parse(frame.data)
              if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                data = parsed as Record<string, unknown>
              }
            } catch {
              // Not JSON: forward the event without a payload.
            }
            if (isAlive()) send({ id: frame.id || randomUUID(), type: frame.event, data })
          }
          if (done) break
        }
      } catch {
        if (abort.signal.aborted) return
      }
      // A reconnect asked for (a wake) dials at once; a dropped stream backs off first, and a
      // wake during the back-off ends it.
      if (!reconnecting) {
        backoff = new AbortController()
        await sleep(5_000, AbortSignal.any([abort.signal, backoff.signal])).catch(() => undefined)
        backoff = null
      }
      reconnecting = false
    }
  }
  void run().finally(() => activityReconnects.delete(reconnect))

  return () => {
    activityReconnects.delete(reconnect)
    abort.abort()
  }
}

/**
 * The providers the server offers. One this build does not know yet (a newer server) is left
 * out instead of failing the whole list; a known provider whose entry is malformed still fails.
 */
export async function listHealModels() {
  return HealModelCatalogSchema.parse(dropUnknownProviders((await request('/runs/models')).body))
}

export async function getRepositoryHealSettings(id: string) {
  return RepositoryHealStatusSchema.parse(
    (await request(`/github/repositories/${encodeURIComponent(id)}/heal-settings`)).body,
  )
}
export async function listRepositoryHealSettings() {
  const body = (await request('/github/repositories/heal-settings')).body
  return RepositoryHealStatusListSchema.parse(
    typeof body === 'object' && body !== null && 'repositories' in body ? body.repositories : null,
  )
}
export async function stopAllRepositoryHealing() {
  const body = (await request('/github/repositories/heal-settings/stop-all', { method: 'POST' }))
    .body
  return z.object({ stopped: z.number().int().nonnegative() }).parse(body).stopped
}
export async function setRepositoryHealSettings(id: string, settings: RepositoryHealSettings) {
  return RepositoryHealStatusSchema.parse(
    (
      await request(`/github/repositories/${encodeURIComponent(id)}/heal-settings`, {
        method: 'PUT',
        body: settings,
      })
    ).body,
  )
}
