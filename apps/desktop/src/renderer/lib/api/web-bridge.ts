/**
 * Browser AdamantApi: talks to the hosted API with a session token in sessionStorage.
 * Electron still keeps the token in main; this module installs only when preload is absent.
 */
import {
  ConflictResolutionListSchema,
  ConflictSettingsStatusSchema,
  HealModelCatalogSchema,
  RepositoryHealStatusListSchema,
  RepositoryHealStatusSchema,
} from '@adamant/contract'
import {
  externalUrl,
  LOCAL_SETTINGS_KEYS,
  type ActivityMessage,
  type AdamantApi,
  type ApiHealth,
  type ApiRunDetail,
  type AuthStatus,
  type CreateRunRequest,
  type EscalateRunRequest,
  type HitlDecisionRequest,
  type HitlDecisionResult,
  type LocalSettingsKey,
  type LocalSettingsSnapshot,
  type Repository,
  type RunControlRequest,
  type RunListQuery,
  type UserSettings,
} from '@adamant/desktop-contract'
import {
  apiErrorMessage,
  apiErrorReference,
  cliLoginStart,
  createdRun,
  hitlDecisionResult,
  isPending,
  repositoryList,
  runDetail,
  runList,
  runListPage,
  sessionToken,
  settings,
  user,
  type CliLoginStart,
} from '../../../main/validate.mts'
import { parseSse, resolveWebApiUrl } from './web-api-url.ts'
import { connectLocalHost, localHostUnavailable, type LocalHostClient } from './web-host-client.ts'

const TOKEN_KEY = 'adamant:web-session-token'
const REQUEST_TIMEOUT_MS = 15_000
const SIGN_IN_TIMEOUT_MS = 15 * 60_000
const POLL_INTERVAL_MS = 2_000
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

const HOST_REQUIRED = 'Start Adamant on this computer to use this.'

let apiUrl = resolveWebApiUrl()
let status: AuthStatus = { state: 'signed-out', apiUrl }
let pendingLogin: { id: string; abort: AbortController } | null = null
let sessionVersion = 0
const authListeners = new Set<(next: AuthStatus) => void>()
let localHost: LocalHostClient | null = null

function broadcast(next: AuthStatus): void {
  status = next
  for (const listener of authListeners) listener(next)
}

function loadToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

function saveToken(token: string): void {
  sessionStorage.setItem(TOKEN_KEY, token)
}

function clearToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    // Storage may be blocked.
  }
}

class WebApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function send(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  token: string | null,
): Promise<{ status: number; body: unknown }> {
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
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    throw new WebApiError(timedOut ? 'The API timed out.' : 'The API could not be reached.', 0)
  }

  const body: unknown = await response.json().catch(() => null)
  if (!response.ok && response.status !== 202) {
    const said = apiErrorMessage(body)
    const reference = apiErrorReference(body)
    throw new WebApiError(
      said ??
        (reference
          ? `The API failed (reference ${reference}).`
          : `The API answered ${response.status}.`),
      response.status,
    )
  }
  return { status: response.status, body }
}

async function request(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  options: { auth?: boolean } = { auth: true },
): Promise<{ status: number; body: unknown }> {
  if (!options.auth) return send(path, init, null)

  const version = sessionVersion
  const token = loadToken()
  if (!token || version !== sessionVersion) {
    throw new WebApiError('Sign in to load your heals and repositories.', 401)
  }
  try {
    return await send(path, init, token)
  } catch (error) {
    if (error instanceof WebApiError && error.status === 401) {
      sessionVersion++
      clearToken()
      if (!pendingLogin) {
        broadcast({ state: 'signed-out', apiUrl, error: 'Your session ended. Sign in again.' })
      }
    }
    throw error
  }
}

async function refreshUser(): Promise<AuthStatus> {
  try {
    const { body } = await request('/auth/me')
    return { state: 'signed-in', apiUrl, user: user(body) }
  } catch (error) {
    if (error instanceof WebApiError && error.status === 401) {
      return { state: 'signed-out', apiUrl }
    }
    return {
      state: 'signed-out',
      apiUrl,
      error: error instanceof Error ? error.message : 'Could not load your account.',
    }
  }
}

async function pollForToken(login: CliLoginStart, signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, POLL_INTERVAL_MS)
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(new DOMException('Aborted', 'AbortError'))
        },
        { once: true },
      )
    })
    let reply: { status: number; body: unknown }
    try {
      reply = await request(
        '/auth/github/cli/token',
        { method: 'POST', body: { loginId: login.loginId, pollSecret: login.pollSecret } },
        { auth: false },
      )
    } catch (error) {
      const code = error instanceof WebApiError ? error.status : null
      if (code !== null && (code === 0 || code === 429 || code >= 500)) continue
      throw error
    }
    const { status: code, body } = reply
    if (code === 202 || isPending(body)) continue
    const token = sessionToken(body)
    if (token) return token
    throw new Error('Sign-in failed.')
  }
  throw new Error('Sign-in timed out. Start it again.')
}

function readLocalSettings(): LocalSettingsSnapshot {
  const snapshot: LocalSettingsSnapshot = {}
  try {
    for (const key of LOCAL_SETTINGS_KEYS) {
      const value = localStorage.getItem(key)
      if (value !== null) snapshot[key] = value
    }
  } catch {
    // optional
  }
  return snapshot
}

function createHostedApi(): Partial<AdamantApi> {
  return {
    async getAppInfo() {
      return {
        name: 'Adamant',
        version: import.meta.env.VITE_APP_VERSION ?? '0.0.0-web',
        platform: 'web',
        arch: 'browser',
        isPackaged: true,
        versions: { electron: '', chrome: '', node: '', v8: '' },
      }
    },

    async getAuthStatus() {
      if (pendingLogin || status.state === 'signed-in') return status
      const version = sessionVersion
      if (!loadToken()) return status
      if (pendingLogin || version !== sessionVersion) return status
      const refreshed = await refreshUser()
      if (!pendingLogin && version === sessionVersion) status = refreshed
      return status
    },

    async startGithubSignIn() {
      if (pendingLogin) {
        pendingLogin.abort.abort()
        pendingLogin = null
      }
      const id = crypto.randomUUID()
      const abort = new AbortController()
      pendingLogin = { id, abort }
      let login: CliLoginStart
      try {
        const { body } = await request(
          '/auth/github/cli/start',
          { method: 'POST' },
          { auth: false },
        )
        if (abort.signal.aborted) return status
        login = cliLoginStart(body)
      } catch (error) {
        if (abort.signal.aborted) return status
        pendingLogin = null
        throw error
      }
      const verificationUrl = externalUrl(new URL(login.beginPath, apiUrl).href)
      if (!verificationUrl) {
        pendingLogin = null
        throw new Error('Sign-in link was invalid.')
      }
      broadcast({ state: 'pending', apiUrl, userCode: login.userCode, verificationUrl })
      window.open(verificationUrl, '_blank', 'noopener,noreferrer')

      void pollForToken(login, abort.signal)
        .then(async (token) => {
          if (pendingLogin?.id !== id) return
          const { body } = await send('/auth/me', {}, token)
          const account = user(body)
          if (pendingLogin?.id !== id) return
          sessionVersion++
          pendingLogin = null
          saveToken(token)
          broadcast({ state: 'signed-in', apiUrl, user: account })
        })
        .catch((error: unknown) => {
          if (pendingLogin?.id !== id) return
          pendingLogin = null
          const message = error instanceof Error ? error.message : 'Sign-in failed.'
          broadcast({ state: 'signed-out', apiUrl, error: message })
        })

      return status
    },

    async cancelSignIn() {
      if (pendingLogin) {
        pendingLogin.abort.abort()
        pendingLogin = null
        status = { state: 'signed-out', apiUrl }
      }
      return status
    },

    async signOut() {
      if (pendingLogin) {
        pendingLogin.abort.abort()
        pendingLogin = null
      }
      sessionVersion++
      const token = loadToken()
      clearToken()
      broadcast({ state: 'signed-out', apiUrl })
      if (token) {
        await send('/auth/logout', { method: 'POST' }, token).catch(() => undefined)
      }
      return status
    },

    async deleteAccount(githubLogin: string) {
      const token = loadToken()
      if (!token) throw new Error('Sign in again before deleting this account.')
      await request('/auth/me', {
        method: 'DELETE',
        body: { githubLogin: githubLogin.trim() },
      })
      sessionVersion++
      clearToken()
      broadcast({ state: 'signed-out', apiUrl })
      return status
    },

    onAuthChanged(callback) {
      authListeners.add(callback)
      return () => {
        authListeners.delete(callback)
      }
    },

    async listRuns() {
      return runList((await request('/runs')).body)
    },

    async listRunsPage(query?: RunListQuery) {
      const params = new URLSearchParams()
      params.set('includeMeta', '1')
      if (query?.status && query.status.length > 0) params.set('status', query.status.join(','))
      if (query?.repositoryId) params.set('repositoryId', query.repositoryId)
      if (query?.q) params.set('q', query.q)
      if (query?.from) params.set('from', query.from)
      if (query?.to) params.set('to', query.to)
      if (query?.limit !== undefined) params.set('limit', String(query.limit))
      if (query?.offset !== undefined) params.set('offset', String(query.offset))
      return runListPage((await request(`/runs?${params.toString()}`)).body)
    },

    async getRun(id: string) {
      return runDetail((await request(`/runs/${encodeURIComponent(id)}`)).body) as ApiRunDetail
    },

    async createRun(input: CreateRunRequest) {
      if (!COMMIT_SHA.test(input.sourceSha)) {
        throw new Error('sourceSha must be a full 40-character commit SHA')
      }
      const { body } = await request('/runs', {
        method: 'POST',
        headers: { 'Idempotency-Key': `web-${crypto.randomUUID()}` },
        body: input,
      })
      return createdRun(body)
    },

    async stopRun(id: string, options?: RunControlRequest) {
      const hasBody = options?.expectedVersion !== undefined || options?.reason !== undefined
      const { body } = await request(`/runs/${encodeURIComponent(id)}/stop`, {
        method: 'POST',
        ...(hasBody ? { body: options } : {}),
      })
      return createdRun(body)
    },

    async resumeRun(id: string, options?: RunControlRequest) {
      const hasBody = options?.expectedVersion !== undefined || options?.reason !== undefined
      const { body } = await request(`/runs/${encodeURIComponent(id)}/resume`, {
        method: 'POST',
        ...(hasBody ? { body: options } : {}),
      })
      return createdRun(body)
    },

    async escalateRun(id: string, input: EscalateRunRequest) {
      const { body } = await request(`/runs/${encodeURIComponent(id)}/escalate`, {
        method: 'POST',
        body: input,
      })
      return createdRun(body)
    },

    async hitlDecision(id: string, input: HitlDecisionRequest): Promise<HitlDecisionResult> {
      const { expectedVersion, ...payload } = input
      const { body } = await request(`/runs/${encodeURIComponent(id)}/hitl`, {
        method: 'POST',
        ...(expectedVersion !== undefined
          ? { headers: { 'If-Match': String(expectedVersion) } }
          : {}),
        body: payload,
      })
      return hitlDecisionResult(body)
    },

    async listHealModels() {
      return HealModelCatalogSchema.parse((await request('/runs/models')).body) as Awaited<
        ReturnType<AdamantApi['listHealModels']>
      >
    },

    async listRepositories() {
      return repositoryList((await request('/github/repositories')).body) as Repository[]
    },

    async getRepositoryHealSettings(repositoryId: string) {
      return RepositoryHealStatusSchema.parse(
        (await request(`/github/repositories/${encodeURIComponent(repositoryId)}/heal-settings`))
          .body,
      ) as Awaited<ReturnType<AdamantApi['getRepositoryHealSettings']>>
    },

    async listRepositoryHealSettings() {
      return RepositoryHealStatusListSchema.parse(
        (await request('/github/repositories/heal-settings')).body,
      ) as Awaited<ReturnType<AdamantApi['listRepositoryHealSettings']>>
    },

    async stopAllRepositoryHealing() {
      const body = (
        await request('/github/repositories/heal-settings/stop-all', { method: 'POST' })
      ).body
      const rec = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
      return typeof rec.stopped === 'number' ? rec.stopped : 0
    },

    async setRepositoryHealSettings(repositoryId, settingsInput) {
      return RepositoryHealStatusSchema.parse(
        (
          await request(`/github/repositories/${encodeURIComponent(repositoryId)}/heal-settings`, {
            method: 'PUT',
            body: settingsInput,
          })
        ).body,
      ) as Awaited<ReturnType<AdamantApi['setRepositoryHealSettings']>>
    },

    async getRepositoryConflicts(repositoryId: string) {
      const parsed = ConflictResolutionListSchema.parse(
        (await request(`/repositories/${encodeURIComponent(repositoryId)}/conflicts`)).body,
      )
      return parsed.conflicts as Awaited<ReturnType<AdamantApi['getRepositoryConflicts']>>
    },

    async getRepositoryConflictSettings(repositoryId: string) {
      return ConflictSettingsStatusSchema.parse(
        (await request(`/repositories/${encodeURIComponent(repositoryId)}/conflicts/settings`))
          .body,
      ) as Awaited<ReturnType<AdamantApi['getRepositoryConflictSettings']>>
    },

    async setRepositoryConflictSettings(repositoryId, conflictSettings) {
      return ConflictSettingsStatusSchema.parse(
        (
          await request(`/repositories/${encodeURIComponent(repositoryId)}/conflicts/settings`, {
            method: 'PUT',
            body: conflictSettings,
          })
        ).body,
      ) as Awaited<ReturnType<AdamantApi['setRepositoryConflictSettings']>>
    },

    async getSettings(): Promise<UserSettings> {
      return settings((await request('/settings')).body)
    },

    async setAutoMerge(autoMerge: boolean) {
      return settings((await request('/settings', { method: 'PUT', body: { autoMerge } })).body)
    },

    subscribeActivity(callback: (message: ActivityMessage) => void) {
      const abort = new AbortController()
      let lastEventId: string | null = null
      const run = async () => {
        while (!abort.signal.aborted) {
          try {
            const token = loadToken()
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
                  // forward without payload
                }
                callback({ id: frame.id || crypto.randomUUID(), type: frame.event, data })
              }
              if (done) break
            }
          } catch {
            if (abort.signal.aborted) return
          }
          await new Promise((resolve) => setTimeout(resolve, 5_000))
        }
      }
      void run()
      return () => abort.abort()
    },

    async getLocalSettings() {
      return readLocalSettings()
    },

    async setLocalSetting(key: LocalSettingsKey, value: string | null) {
      try {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      } catch {
        // optional
      }
    },

    async setChromeColors() {
      // No native chrome in the browser.
    },

    async checkApiHealth(): Promise<ApiHealth> {
      const started = performance.now()
      const checkedAt = new Date().toISOString()
      try {
        await request('/health', {}, { auth: false })
        return {
          ok: true,
          latencyMs: Math.round(performance.now() - started),
          error: null,
          checkedAt,
        }
      } catch (error) {
        return {
          ok: false,
          latencyMs: null,
          error: error instanceof Error ? error.message : 'The API did not answer.',
          checkedAt,
        }
      }
    },
  }
}

function withDesktopStubs(hosted: Partial<AdamantApi>): AdamantApi {
  return new Proxy(hosted, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver)
      if (prop in target) return Reflect.get(target, prop, receiver)
      if (typeof prop === 'string' && prop.startsWith('on')) {
        return () => () => {}
      }
      return (..._args: unknown[]) => {
        if (localHost !== null) {
          return localHost.invoke(String(prop), ..._args)
        }
        return Promise.reject(new Error(`${String(prop)}: ${HOST_REQUIRED}`))
      }
    },
  }) as AdamantApi
}

/** True when the page was loaded by Electron's preload bridge. */
export function hasElectronBridge(): boolean {
  const bridge = (window as { adamant?: { getAuthStatus?: unknown } }).adamant
  return typeof bridge?.getAuthStatus === 'function'
}

/**
 * Installs the browser AdamantApi on `window.adamant` when Electron did not. Probes for a
 * local desktop host in the background so worktrees/terminals/agents work once paired.
 */
export function installWebBridge(): AdamantApi | null {
  if (hasElectronBridge()) return null

  try {
    apiUrl = resolveWebApiUrl()
  } catch (error) {
    console.error('[adamant] web API URL is not usable', error)
    apiUrl = 'invalid'
  }
  status = { state: 'signed-out', apiUrl }

  const api = withDesktopStubs(createHostedApi())
  ;(window as { adamant: AdamantApi }).adamant = api

  void connectLocalHost()
    .then((host) => {
      localHost = host
    })
    .catch((error: unknown) => {
      if (!localHostUnavailable(error)) {
        console.warn('[adamant] local host bridge', error)
      }
    })

  return api
}
