import { randomUUID } from 'node:crypto'
import { BrowserWindow, shell } from 'electron'
import {
  IpcChannel,
  externalUrl,
  type ActivityMessage,
  type ApiHealth,
  type ApiRunDetail,
  type AuthStatus,
  type CreateRunRequest,
  type Repository,
  type RunSummary,
  type UserSettings,
} from '@adamant/shared'
import { parseSse, resolveApiUrl } from './api-url.mjs'
import { clearToken, loadToken, saveToken } from './session-store'
import * as parse from './validate.mjs'

const REQUEST_TIMEOUT_MS = 15_000
/** The API keeps a terminal login open for 15 minutes (OAUTH_STATE_MAX_AGE_SECONDS). */
const SIGN_IN_TIMEOUT_MS = 15 * 60_000
const POLL_INTERVAL_MS = 2_000
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

let apiUrlError: string | null = null
const apiUrl = (() => {
  try {
    return resolveApiUrl(process.env.ADAMANT_API_URL)
  } catch (error) {
    apiUrlError = error instanceof Error ? error.message : String(error)
    return 'invalid'
  }
})()

let status: AuthStatus = { state: 'signed-out', apiUrl }
let pendingLogin: { id: string; abort: AbortController } | null = null

function broadcast(next: AuthStatus) {
  status = next
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(IpcChannel.AuthChanged, next)
  }
}

async function request(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  options: { auth?: boolean } = { auth: true },
): Promise<{ status: number; body: unknown }> {
  if (apiUrlError) throw new Error(apiUrlError)

  const headers: Record<string, string> = { Accept: 'application/json', ...init.headers }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.auth) {
    const token = await loadToken()
    if (!token) throw new ApiError('Sign in to load data from the Adamant API.', 401)
    headers.Authorization = `Bearer ${token}`
  }

  let response: Response
  try {
    response = await fetch(new URL(path, apiUrl), {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    })
  } catch {
    throw new ApiError(
      `Can't reach the Adamant API at ${apiUrl}. Start it with "pnpm --filter @adamant/server dev", or set ADAMANT_API_URL.`,
      0,
    )
  }

  const body: unknown = await response.json().catch(() => null)

  if (response.status === 401 && options.auth) {
    await clearToken()
    broadcast({ state: 'signed-out', apiUrl, error: 'Your session ended. Sign in again.' })
  }
  if (!response.ok && response.status !== 202) {
    throw new ApiError(
      parse.apiErrorMessage(body) ?? `The API answered ${response.status}.`,
      response.status,
    )
  }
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
      error: error instanceof Error ? error.message : 'Could not load your account.',
    }
  }
}

export async function getAuthStatus(): Promise<AuthStatus> {
  if (pendingLogin || status.state === 'signed-in') return status
  if (!(await loadToken())) return status
  status = await refreshUser()
  return status
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('cancelled'))
      },
      { once: true },
    )
  })

async function pollForToken(login: parse.CliLoginStart, signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS, signal)
    const { status: code, body } = await request(
      '/auth/github/cli/token',
      { method: 'POST', body: { loginId: login.loginId, pollSecret: login.pollSecret } },
      { auth: false },
    )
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

  const { body } = await request('/auth/github/cli/start', { method: 'POST' }, { auth: false })
  const login = parse.cliLoginStart(body)
  const verificationUrl = externalUrl(new URL(login.beginPath, apiUrl).href)
  if (!verificationUrl) throw new parse.BadResponseError('sign-in link')

  const id = randomUUID()
  const abort = new AbortController()
  pendingLogin = { id, abort }
  broadcast({ state: 'pending', apiUrl, userCode: login.userCode, verificationUrl })
  await shell.openExternal(verificationUrl)

  void pollForToken(login, abort.signal)
    .then(async (token) => {
      if (pendingLogin?.id !== id) return
      pendingLogin = null
      await saveToken(token)
      broadcast(await refreshUser())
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

export async function signOut(): Promise<AuthStatus> {
  cancelSignIn()
  const token = await loadToken()
  if (token) {
    // Revoke on the server too; a failure there must not keep the person signed in.
    await request('/auth/logout', { method: 'POST' }).catch(() => undefined)
  }
  await clearToken()
  broadcast({ state: 'signed-out', apiUrl })
  return status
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

export async function getRun(id: string): Promise<ApiRunDetail> {
  return parse.runDetail((await request(`/runs/${encodeURIComponent(id)}`)).body)
}

export async function createRun(input: CreateRunRequest): Promise<RunSummary> {
  if (!COMMIT_SHA.test(input.sourceSha)) {
    throw new Error('sourceSha must be a full 40-character commit SHA')
  }
  const { body } = await request('/runs', {
    method: 'POST',
    headers: { 'Idempotency-Key': `desktop-${randomUUID()}` },
    body: { repositoryId: input.repositoryId, sourceSha: input.sourceSha },
  })
  return parse.createdRun(body)
}

export async function listRepositories(): Promise<Repository[]> {
  return parse.repositoryList((await request('/github/repositories')).body)
}

export async function getSettings(): Promise<UserSettings> {
  return parse.settings((await request('/settings')).body)
}

export async function setAutoMerge(autoMerge: boolean): Promise<UserSettings> {
  return parse.settings((await request('/settings', { method: 'PUT', body: { autoMerge } })).body)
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

  const run = async () => {
    while (!abort.signal.aborted && isAlive()) {
      try {
        const token = await loadToken()
        if (!token) return
        const response = await fetch(new URL('/activity', apiUrl), {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${token}`,
            ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
          },
          signal: abort.signal,
        })
        if (!response.ok || !response.body) throw new Error(`activity ${response.status}`)

        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          const { frames, rest } = parseSse(buffer + value)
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
        }
      } catch {
        if (abort.signal.aborted) return
      }
      await sleep(5_000, abort.signal).catch(() => undefined)
    }
  }
  void run()

  return () => abort.abort()
}
