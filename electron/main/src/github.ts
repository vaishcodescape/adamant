import { type GithubRepository, type OnboardingStatus } from '@adamant/shared'

// ---------------------------------------------------------------------------
// Injectable dependencies
//
// github.ts never imports `electron` directly. All Electron globals (app,
// shell) are injected by ipc.ts at startup via initGithubDeps(). Tests call
// _testOverrideGithub() instead so the Electron path is never reached.
// ---------------------------------------------------------------------------

export type GithubDeps = {
  fetch: typeof globalThis.fetch
  shellOpenExternal: (url: string) => Promise<void>
  /**
   * Absolute path to the JSON file that persists the dismissal flag across
   * launches. Written and read only by the main process.
   */
  onboardingFilePath: () => string
  /**
   * Read the onboarding file contents. Injectable so tests can avoid real FS.
   * Should throw when the file is absent (e.g. ENOENT).
   */
  readOnboardingFile: (path: string) => string
  /**
   * Write the onboarding file contents. Injectable so tests can avoid real FS.
   */
  writeOnboardingFile: (path: string, content: string) => void
  /** ms between poll ticks; 0 in tests to avoid real timers. */
  pollIntervalMs: number
  /** Base URL of the Adamant API. */
  apiUrl: () => string
  /**
   * Returns the session token for outbound API requests. May return null when
   * no session is active; the caller should treat that as a session-expired
   * condition.
   */
  getToken: () => string | null
}

let _deps: GithubDeps | null = null

function d(): GithubDeps {
  if (!_deps) throw new Error('github: dependencies not initialised — call initGithubDeps() first')
  return _deps
}

export function initGithubDeps(deps: GithubDeps): void {
  _deps = deps
}

/** Test-only reset. Sets all deps; token() always returns the provided value. */
export function _testOverrideGithub(
  overrides: Partial<GithubDeps> & { token?: string | null },
): void {
  const token = 'token' in overrides ? (overrides.token ?? null) : 'test-token'
  // Default in-memory file store for tests that don't care about file state.
  // Tests that assert on file contents must supply readOnboardingFile /
  // writeOnboardingFile explicitly.
  let _memFile: string | null = null
  _deps = {
    fetch: globalThis.fetch,
    shellOpenExternal: async () => {},
    onboardingFilePath: () => '/tmp/adamant-test-onboarding.json',
    readOnboardingFile: (_path) => {
      if (_memFile === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return _memFile
    },
    writeOnboardingFile: (_path, content) => {
      _memFile = content
    },
    pollIntervalMs: 0,
    apiUrl: () => 'http://localhost:8787',
    getToken: () => token,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Polling configuration
// ---------------------------------------------------------------------------

const POLL_INTERVAL_MS = 3_000
const POLL_TIMEOUT_MS = 300_000 // 5 minutes
const BACKOFF_FACTOR = 2
const BACKOFF_MAX_MS = 15_000
const MAX_TRANSIENT_FAILS = 20

// ---------------------------------------------------------------------------
// Permanent-error strings (copied from server exports to avoid an import
// dependency on the server package from the Electron main process).
// These must stay in sync with server/api/routes/githubInstall.ts and
// server/api/services/databaseErrors.ts.
// ---------------------------------------------------------------------------

const PERMANENT_503_ERRORS = new Set([
  'Install confirmation needs the hosted API with Postgres.',
  'The GitHub App slug is not configured.',
  'GITHUB_APP_SLUG is not a single GitHub App slug.',
])

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

/**
 * Whether the error from a poll response is transient (worth retrying) or
 * permanent (abort the poll immediately).
 */
type ErrorKind =
  | { kind: 'session-expired' }
  | { kind: 'server-misconfigured' }
  | { kind: 'permanent-503'; message: string }
  | { kind: 'transient' }

function classifyErrorResponse(status: number, body: unknown): ErrorKind {
  if (status === 401) return { kind: 'session-expired' }
  if (status === 500) return { kind: 'server-misconfigured' }

  if (status === 503) {
    const errorText =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as Record<string, unknown>)['error'] === 'string'
        ? (body as { error: string }).error
        : ''

    if (PERMANENT_503_ERRORS.has(errorText)) {
      return { kind: 'permanent-503', message: errorText }
    }
    // Transient 503 (database unavailable) or unknown 503.
    return { kind: 'transient' }
  }

  // Any other unexpected status is treated as transient.
  return { kind: 'transient' }
}

// ---------------------------------------------------------------------------
// Safe error messages (renderer-safe; no tokens, no raw HTTP context)
// ---------------------------------------------------------------------------

function permanentError(message: string): Error {
  return new Error(message)
}

export const ERROR_SESSION_EXPIRED = 'Your session has expired. Please sign in again.'
export const ERROR_SERVER_MISCONFIGURED =
  'Server misconfiguration. Please contact your administrator.'
export const ERROR_NO_DATABASE =
  'Adamant requires a hosted backend with a database. Cannot detect installation.'
export const ERROR_SLUG_UNCONFIGURED = 'The GitHub App is not configured on this server.'
export const ERROR_POLL_TIMEOUT =
  'Installation was not detected within 5 minutes. You can try again.'
export const ERROR_POLL_ABANDONED =
  'The server was unreachable for too long. Please check your connection and try again.'
export const ERROR_CANCELLED = 'Installation check was cancelled.'

function toSafeError(kind: ErrorKind): Error {
  switch (kind.kind) {
    case 'session-expired':
      return permanentError(ERROR_SESSION_EXPIRED)
    case 'server-misconfigured':
      return permanentError(ERROR_SERVER_MISCONFIGURED)
    case 'permanent-503': {
      if (kind.message === 'Install confirmation needs the hosted API with Postgres.') {
        return permanentError(ERROR_NO_DATABASE)
      }
      return permanentError(ERROR_SLUG_UNCONFIGURED)
    }
    case 'transient':
      // Caller handles transient — this path is only reached if we decide to surface it.
      return permanentError('Unexpected server error. Please try again.')
  }
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

function authHeaders(): Record<string, string> {
  const token = d().getToken()
  if (!token) throw permanentError(ERROR_SESSION_EXPIRED)
  return { Authorization: `Bearer ${token}` }
}

async function parseBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// getInstallUrl
// ---------------------------------------------------------------------------

/**
 * Fetches the GitHub App installation URL from the backend.
 * Throws a renderer-safe Error on any failure.
 */
export async function getInstallUrl(): Promise<{ url: string }> {
  let response: Response
  try {
    response = await d().fetch(`${d().apiUrl()}/github/install`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (cause) {
    // Network failure — could be transient, but we surface it so the UI can
    // show a retry prompt rather than leaving the user on a blank screen.
    throw new Error('Could not reach the Adamant API. Please check your connection.', { cause })
  }

  if (response.status === 401) throw permanentError(ERROR_SESSION_EXPIRED)

  if (response.status === 500) throw permanentError(ERROR_SERVER_MISCONFIGURED)

  if (response.status === 503) {
    const body = await parseBody(response)
    const kind = classifyErrorResponse(503, body)
    throw toSafeError(kind)
  }

  if (!response.ok) {
    throw new Error(`Unexpected response from server (${response.status}). Please try again.`)
  }

  const body = await parseBody(response)
  if (
    typeof body !== 'object' ||
    body === null ||
    typeof (body as Record<string, unknown>)['url'] !== 'string'
  ) {
    throw new Error('Unexpected response shape from server. Please try again.')
  }

  return { url: (body as { url: string }).url }
}

// ---------------------------------------------------------------------------
// listRepositories
// ---------------------------------------------------------------------------

/**
 * Returns all repositories known to this Adamant deployment.
 * Throws a renderer-safe Error on session expiry or permanent server error.
 * Returns empty list on transient failures (caller decides whether to retry).
 *
 * Note: this does not throw on transient failures — callers that need to
 * distinguish transient from permanent use listRepositoriesOrThrow.
 */
export async function listRepositoriesOrThrow(signal?: AbortSignal): Promise<GithubRepository[]> {
  let response: Response
  try {
    response = await d().fetch(`${d().apiUrl()}/github/repositories`, {
      headers: authHeaders(),
      signal: signal ?? AbortSignal.timeout(10_000),
    })
  } catch (cause) {
    if (isAbortError(cause)) throw cause
    // Network failure — transient
    throw Object.assign(new Error('Network failure'), { transient: true, cause })
  }

  if (response.status === 401) throw permanentError(ERROR_SESSION_EXPIRED)

  if (response.status === 500) throw permanentError(ERROR_SERVER_MISCONFIGURED)

  if (response.status === 503) {
    const body = await parseBody(response)
    const kind = classifyErrorResponse(503, body)
    if (kind.kind === 'transient') {
      throw Object.assign(new Error('Transient server error'), { transient: true })
    }
    throw toSafeError(kind)
  }

  if (!response.ok) {
    // Treat unknown error codes as transient.
    throw Object.assign(new Error(`Unexpected status ${response.status}`), { transient: true })
  }

  const body = await parseBody(response)
  const repos = parseRepositoryList(body)
  return repos
}

function parseRepositoryList(body: unknown): GithubRepository[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !Array.isArray((body as Record<string, unknown>)['repositories'])
  ) {
    // Invalid shape — treat as transient so we retry rather than abort.
    throw Object.assign(new Error('Invalid response shape from /github/repositories'), {
      transient: true,
    })
  }
  const raw = (body as { repositories: unknown[] }).repositories
  const result: GithubRepository[] = []
  for (const item of raw) {
    if (
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Record<string, unknown>)['id'] === 'string' &&
      typeof (item as Record<string, unknown>)['owner'] === 'string' &&
      typeof (item as Record<string, unknown>)['name'] === 'string' &&
      typeof (item as Record<string, unknown>)['defaultBranch'] === 'string'
    ) {
      result.push(item as GithubRepository)
    }
  }
  return result
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError'
}

function isTransient(e: unknown): boolean {
  return e instanceof Error && (e as Error & { transient?: boolean }).transient === true
}

// ---------------------------------------------------------------------------
// startInstallPoll
// ---------------------------------------------------------------------------

export type PollOptions = {
  /** IDs from GET /github/repositories taken before shell.openExternal. */
  snapshotIds: readonly string[]
  /** AbortSignal for cancellation (from the window's AbortController). */
  signal: AbortSignal
  /** Called on each tick with seconds remaining. */
  onProgress?: (secondsRemaining: number) => void
}

/**
 * Opens the GitHub App installation URL in the system browser, then polls
 * GET /github/repositories until a new repository ID appears.
 *
 * The snapshot is taken by the CALLER immediately before passing it here.
 * The URL is opened inside this function, after the snapshot argument is
 * accepted, so there is no gap between snapshot and browser open.
 *
 * Throws a renderer-safe Error on terminal conditions (session expired,
 * permanent server error, timeout, cancellation, too many transient failures).
 */
export async function startInstallPoll(options: PollOptions): Promise<void> {
  const { snapshotIds, signal, onProgress } = options
  const snapshotSet = new Set(snapshotIds)

  // Fetch the install URL, then open the browser. These two steps are
  // atomic from the snapshot's perspective — the caller already took the
  // snapshot before calling this function.
  const { url } = await getInstallUrl()
  await d().shellOpenExternal(url)

  const startedAt = Date.now()
  let transientFailCount = 0
  // In test mode (pollIntervalMs === 0) we always sleep 0 ms so tests are
  // instant. In production we apply exponential backoff starting at
  // pollIntervalMs (normally 3 s), capped at BACKOFF_MAX_MS.
  const baseIntervalMs = d().pollIntervalMs
  let backoffMs = baseIntervalMs > 0 ? baseIntervalMs : POLL_INTERVAL_MS

  while (true) {
    // Check cancellation before each wait and before each poll.
    if (signal.aborted) throw permanentError(ERROR_CANCELLED)

    const elapsed = Date.now() - startedAt
    if (elapsed >= POLL_TIMEOUT_MS) throw permanentError(ERROR_POLL_TIMEOUT)

    const secondsRemaining = Math.max(0, Math.ceil((POLL_TIMEOUT_MS - elapsed) / 1_000))
    onProgress?.(secondsRemaining)

    // When baseIntervalMs is 0 (test mode), always skip the sleep entirely.
    try {
      await sleep(baseIntervalMs === 0 ? 0 : backoffMs, signal)
    } catch {
      // sleep() rejects with AbortError when the signal fires mid-sleep.
      throw permanentError(ERROR_CANCELLED)
    }
    if (signal.aborted) throw permanentError(ERROR_CANCELLED)

    let repos: GithubRepository[]
    try {
      repos = await listRepositoriesOrThrow(signal)
      // Successful response — reset transient counter and backoff.
      transientFailCount = 0
      backoffMs = baseIntervalMs > 0 ? baseIntervalMs : POLL_INTERVAL_MS
    } catch (cause) {
      if (isAbortError(cause)) throw permanentError(ERROR_CANCELLED)
      if (isTransient(cause)) {
        transientFailCount++
        if (transientFailCount >= MAX_TRANSIENT_FAILS) {
          throw permanentError(ERROR_POLL_ABANDONED)
        }
        // Exponential backoff for transient failures only (no-op in test mode).
        if (baseIntervalMs > 0) {
          backoffMs = Math.min(backoffMs * BACKOFF_FACTOR, BACKOFF_MAX_MS)
        }
        continue
      }
      // Permanent error — propagate immediately.
      throw cause
    }

    // New IDs means a repository-access change was observed. This does not
    // identify who initiated the installation or which administrator acted.
    const newIds = repos.filter((r) => !snapshotSet.has(r.id))
    if (newIds.length > 0) return
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(Object.assign(new Error('AbortError'), { name: 'AbortError' }))
      },
      { once: true },
    )
  })
}

// ---------------------------------------------------------------------------
// Onboarding persistence
// ---------------------------------------------------------------------------

type OnboardingFile = { dismissed: boolean }

function readOnboardingFile(): OnboardingFile {
  try {
    const raw = d().readOnboardingFile(d().onboardingFilePath())
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>)['dismissed'] === 'boolean'
    ) {
      return { dismissed: (parsed as OnboardingFile).dismissed }
    }
    return { dismissed: false }
  } catch {
    // File absent or corrupt — treat as not dismissed.
    return { dismissed: false }
  }
}

function writeOnboardingFile(value: OnboardingFile): void {
  try {
    d().writeOnboardingFile(d().onboardingFilePath(), JSON.stringify(value))
  } catch {
    // Filesystem failure — best-effort. The wizard will reappear on restart.
  }
}

/**
 * Records that the user explicitly chose to defer the wizard.
 * Written only when no repositories are present (the caller ensures this).
 */
export function dismissOnboarding(): void {
  writeOnboardingFile({ dismissed: true })
}

/**
 * Checks the combined onboarding status:
 *   1. Calls GET /github/repositories (backend source of truth).
 *   2. If repos are present, clears the dismissed flag and returns
 *      { reposPresent: true, dismissed: false }.
 *   3. Otherwise reads the local dismissal file.
 *
 * Never throws — returns { reposPresent: false, dismissed: false } on any
 * API failure so the wizard appears (fail-open toward showing the wizard).
 */
export async function checkOnboarding(): Promise<OnboardingStatus> {
  let repos: GithubRepository[]
  try {
    repos = await listRepositoriesOrThrow()
  } catch {
    // Any error — show the wizard rather than hiding it.
    return { reposPresent: false, dismissed: false }
  }

  if (repos.length > 0) {
    // Repos are present — installation is confirmed. Clear the dismissal flag
    // so that if repositories later disappear the wizard reappears correctly.
    writeOnboardingFile({ dismissed: false })
    return { reposPresent: true, dismissed: false }
  }

  // No repos — check the local preference.
  const file = readOnboardingFile()
  return { reposPresent: false, dismissed: file.dismissed }
}

/**
 * Clears the dismissal flag. Called on logout and after a successful poll,
 * so that a fresh user on the same machine or a user whose installation was
 * removed sees the wizard again.
 */
export function clearOnboardingDismissal(): void {
  writeOnboardingFile({ dismissed: false })
}
