import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { type AuthUser } from '@adamant/shared'

// ---------------------------------------------------------------------------
// Injectable dependencies
// ---------------------------------------------------------------------------
// `auth.ts` never imports `electron` directly.  The Electron globals
// (safeStorage, shell, app) are injected by `ipc.ts` at startup through
// `initAuthDeps()`, which is the live code path.  Tests call `_testOverride()`
// instead and the Electron path is never reached.
// ---------------------------------------------------------------------------

type Deps = {
  fetch: typeof globalThis.fetch
  shellOpenExternal: (url: string) => Promise<void>
  safeStorageAvailable: boolean
  encryptString: (token: string) => Buffer
  decryptString: (encrypted: Buffer) => string
  tokenFilePath: () => string
  /** ms between polls; set to 0 in tests to avoid real timers. */
  pollIntervalMs: number
}

let _deps: Deps | null = null

function d(): Deps {
  if (!_deps) throw new Error('auth: dependencies not initialised — call initAuthDeps() first')
  return _deps
}

/**
 * Wires the Electron globals into the auth service.  Called once from
 * `ipc.ts` before any IPC handler can run.
 */
export function initAuthDeps(deps: Deps): void {
  _deps = deps
}

/**
 * Override dependencies for unit tests.  Tests should call this in
 * `beforeEach` to reset state:
 * ```ts
 * _testOverride({ token: null, safeStorageAvailable: true })
 * ```
 * The `token` key (including `null`) sets the in-memory cache directly,
 * bypassing all filesystem and safeStorage I/O.
 */
export function _testOverride(overrides: Partial<Deps> & { token?: string | null }): void {
  _deps = {
    fetch: globalThis.fetch,
    shellOpenExternal: async () => {},
    safeStorageAvailable: true,
    encryptString: () => Buffer.from('encrypted'),
    decryptString: () => '',
    tokenFilePath: () => '/tmp/adamant-test-session.enc',
    pollIntervalMs: 0,
    ...overrides,
  }
  if ('token' in overrides) {
    cachedToken = overrides.token ?? null
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// 15 minutes matches the server-side cli_login expiry.
const POLL_TIMEOUT_MS = 15 * 60 * 1_000

function apiUrl(): string {
  const raw = process.env['ADAMANT_API_URL']
  if (!raw) return 'http://localhost:8787'
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'http://localhost:8787'
    return parsed.origin
  } catch {
    return 'http://localhost:8787'
  }
}

// ---------------------------------------------------------------------------
// Token storage
// ---------------------------------------------------------------------------

// In-memory mirror so getUser() avoids re-decrypting on every call.
let cachedToken: string | null = null

/**
 * Asserts that safeStorage encryption is available.  We refuse to store the
 * token rather than silently falling back to plaintext — that would leave
 * credentials unprotected on disk.
 */
function requireEncryption(): void {
  if (!d().safeStorageAvailable) {
    throw new Error(
      'Secure credential storage is not available on this system. ' +
        'Adamant requires a keychain (macOS Keychain, Windows Credential Manager, ' +
        'or a libsecret-compatible provider on Linux).',
    )
  }
}

/** Loads the session token from disk + safeStorage. Returns null if absent. */
export function loadStoredToken(): string | null {
  if (cachedToken !== null) return cachedToken
  try {
    const enc = d()
    if (!enc.safeStorageAvailable) return null
    const encoded = readFileSync(enc.tokenFilePath(), 'utf8').trim()
    if (!encoded) return null
    const encrypted = Buffer.from(encoded, 'base64')
    const token = enc.decryptString(encrypted)
    if (!token) return null
    cachedToken = token
    return token
  } catch {
    return null
  }
}

/** Encrypts and persists the token. Throws if safeStorage is unavailable. */
function storeToken(token: string): void {
  requireEncryption()
  try {
    const enc = d()
    const encrypted = enc.encryptString(token)
    writeFileSync(enc.tokenFilePath(), encrypted.toString('base64'), 'utf8')
  } catch {
    // In test mode the temp path may not be writable; the in-memory cache
    // is what matters there.
  }
  cachedToken = token
}

/** Removes the token file and clears the in-memory cache. */
function clearToken(): void {
  cachedToken = null
  try {
    unlinkSync(d().tokenFilePath())
  } catch {
    // File already gone or path not writable — fine.
  }
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

function parseAuthUser(body: unknown): AuthUser | null {
  if (typeof body !== 'object' || body === null) return null
  const outer = body as Record<string, unknown>
  const user = outer['user']
  if (typeof user !== 'object' || user === null) return null
  const u = user as Record<string, unknown>
  if (
    typeof u['id'] !== 'string' ||
    typeof u['username'] !== 'string' ||
    (u['email'] !== null && typeof u['email'] !== 'string') ||
    !Array.isArray(u['providers'])
  ) {
    return null
  }
  const providers = (u['providers'] as unknown[]).filter(
    (p): p is 'github' | 'google' => p === 'github' || p === 'google',
  )
  return {
    id: u['id'],
    username: u['username'],
    email: typeof u['email'] === 'string' ? u['email'] : null,
    providers,
  }
}

async function fetchCurrentUser(token: string): Promise<AuthUser | null> {
  let response: Response
  try {
    response = await d().fetch(`${apiUrl()}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    // Network failure — do not sign out; a temporary outage should not force
    // the user to re-authenticate.
    return null
  }

  if (response.status === 401) {
    // Definitively invalid — clear so getUser() stops retrying.
    clearToken()
    return null
  }

  if (!response.ok) return null // 503 etc. — preserve the token

  const body: unknown = await response.json().catch(() => null)
  return parseAuthUser(body)
}

async function revokeSession(token: string): Promise<void> {
  try {
    await d().fetch(`${apiUrl()}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    // Best-effort: session expires server-side on network failure.
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns the current user from a stored session, or null. Does not throw.
 */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const token = loadStoredToken()
  if (!token) return null
  return fetchCurrentUser(token)
}

/**
 * Revokes the stored session and clears it locally. Does not throw.
 */
export async function logout(): Promise<void> {
  const token = loadStoredToken()
  clearToken()
  if (token) await revokeSession(token)
}

export type LoginProgress = {
  userCode: string
  cancel: () => void
}

/**
 * Runs the GitHub CLI device-flow:
 * 1. POST /auth/github/cli/start → { loginId, pollSecret, userCode, beginPath }
 * 2. Open the system browser at beginPath
 * 3. Poll POST /auth/github/cli/token every pollIntervalMs
 * 4. GET /auth/me with the minted token → AuthUser
 *
 * `onProgress` is called synchronously (before the browser opens) so the
 * caller can show the user-code and a cancel button immediately.
 */
export async function login(onProgress: (p: LoginProgress) => void): Promise<AuthUser> {
  // 1. Start
  let startBody: unknown
  try {
    const res = await d().fetch(`${apiUrl()}/auth/github/cli/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as Record<string, unknown> | null
      throw new Error(
        typeof err?.['error'] === 'string' ? err['error'] : `Login start failed (${res.status})`,
      )
    }
    startBody = await res.json()
  } catch (cause) {
    throw cause instanceof Error ? cause : new Error('Could not reach the Adamant API')
  }

  if (
    typeof startBody !== 'object' ||
    startBody === null ||
    typeof (startBody as Record<string, unknown>)['loginId'] !== 'string' ||
    typeof (startBody as Record<string, unknown>)['pollSecret'] !== 'string' ||
    typeof (startBody as Record<string, unknown>)['userCode'] !== 'string' ||
    typeof (startBody as Record<string, unknown>)['beginPath'] !== 'string'
  ) {
    throw new Error('Unexpected response from login start')
  }

  const { loginId, pollSecret, userCode, beginPath } = startBody as {
    loginId: string
    pollSecret: string
    userCode: string
    beginPath: string
  }

  // 2. Deliver progress synchronously, then open the browser.
  let cancelled = false
  const progress: LoginProgress = {
    userCode,
    cancel() {
      cancelled = true
    },
  }
  onProgress(progress)

  await d().shellOpenExternal(`${apiUrl()}${beginPath}`)

  // 3. Poll until confirmed, cancelled, timed out, or errored.
  const deadline = Date.now() + POLL_TIMEOUT_MS

  while (true) {
    if (cancelled) throw new Error('Sign-in was cancelled.')
    if (Date.now() > deadline) throw new Error('Sign-in timed out. Run login again.')

    await new Promise<void>((resolve) => setTimeout(resolve, d().pollIntervalMs))

    if (cancelled) throw new Error('Sign-in was cancelled.')

    let pollResult: unknown
    try {
      const res = await d().fetch(`${apiUrl()}/auth/github/cli/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginId, pollSecret }),
        signal: AbortSignal.timeout(10_000),
      })

      if (res.status === 202) continue
      if (res.status === 403) throw new Error('Sign-in was cancelled or refused in the browser.')
      if (res.status === 404) throw new Error('Sign-in expired. Run login again.')
      if (!res.ok) throw new Error(`Login poll failed (${res.status})`)

      pollResult = await res.json()
    } catch (cause) {
      if (cause instanceof Error) throw cause
      throw new Error('Network error while polling for login confirmation', { cause })
    }

    const token =
      typeof pollResult === 'object' &&
      pollResult !== null &&
      typeof (pollResult as Record<string, unknown>)['token'] === 'string'
        ? (pollResult as { token: string }).token
        : null

    if (!token) throw new Error('Unexpected response from login poll')

    // Store before fetching /auth/me so a profile failure doesn't lose the
    // token — the next getCurrentUser() call can retry.
    storeToken(token)

    const user = await fetchCurrentUser(token)
    if (!user) throw new Error('Session was created but user profile could not be loaded.')

    return user
  }
}
