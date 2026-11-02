/**
 * The contract between the Electron main process and the renderer.
 *
 * Both sides import from here, so a channel rename or a payload change is a
 * type error rather than a runtime surprise. Nothing in this package may
 * import `electron` — it is bundled into the renderer as well.
 */

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
  // Auth channels — fulfilled by main, never by the renderer.
  AuthLogin: 'auth:login',
  AuthLoginCancel: 'auth:login-cancel',
  AuthLogout: 'auth:logout',
  AuthGetUser: 'auth:get-user',
  // Push from main → renderer during an active login.
  AuthLoginProgress: 'auth:login-progress',
  // GitHub App installation channels.
  GithubGetInstallUrl: 'github:get-install-url',
  GithubListRepositories: 'github:list-repositories',
  GithubStartInstallPoll: 'github:start-install-poll',
  GithubCancelInstallPoll: 'github:cancel-install-poll',
  GithubDismissOnboarding: 'github:dismiss-onboarding',
  GithubCheckOnboarding: 'github:check-onboarding',
  // Push from main → renderer during an active install poll.
  GithubInstallProgress: 'github:install-progress',
} as const

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel]

export interface AppInfo {
  name: string
  version: string
  /** `process.platform`, e.g. `darwin`, `win32`, `linux`. */
  platform: string
  arch: string
  isPackaged: boolean
  versions: {
    electron: string
    chrome: string
    node: string
    v8: string
  }
}

/**
 * Where renderer-initiated navigation is allowed to end up.
 *
 * Handing an arbitrary URL to the OS is how a renderer reaches things a
 * browser never would: `file://`, `smb://`, and every scheme some other
 * installed app has registered. Only the two web schemes leave the app, and
 * the parsed href is what gets handed on, never the raw string.
 */
export function externalUrl(url: string): string | null {
  let parsed: URL

  try {
    parsed = new URL(url)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  return parsed.href
}

/**
 * The authenticated Adamant user. Mirrors the `/auth/me` response; the session
 * token itself never leaves the main process.
 */
export interface AuthUser {
  id: string
  username: string
  email: string | null
  /** OAuth providers currently linked to this account. */
  providers: ('github' | 'google')[]
}

/**
 * Intermediate state pushed from main → renderer during an active login.
 * The renderer should show this code so the user can verify it matches the
 * browser's confirmation page.
 */
export interface AuthLoginProgress {
  /** The XXXX-XXXX code the browser confirmation page will show. */
  userCode: string
}

/** A repository known to this Adamant deployment. */
export interface GithubRepository {
  id: string
  owner: string
  name: string
  defaultBranch: string
}

/**
 * Persisted onboarding state returned by checkOnboarding.
 *
 * reposPresent — at least one repository is connected; the wizard can be
 *   skipped or closed immediately.
 * dismissed — the user previously chose "Skip for now" without any repos
 *   connected. The wizard can stay hidden until repos appear or it is reset.
 */
export interface OnboardingStatus {
  reposPresent: boolean
  dismissed: boolean
}

/** Arguments for github:start-install-poll. */
export interface GithubInstallPollArgs {
  /** Repository IDs from GET /github/repositories taken before shell.openExternal. */
  snapshotIds: readonly string[]
}

/** Progress pushed from main → renderer during an active install poll. */
export interface GithubInstallProgress {
  secondsRemaining: number
}

/** The surface `preload` exposes on `window.adamant`. */
export interface AdamantApi {
  getAppInfo(): Promise<AppInfo>
  /**
   * Start a GitHub login. Resolves with the authenticated user, or rejects on
   * failure or cancellation. Main pushes an `AuthLoginProgress` event on
   * `auth:login-progress` while the browser is open.
   */
  login(): Promise<AuthUser>
  /**
   * Subscribe to login-progress events (user-code updates while the browser is
   * open). Returns an unsubscribe function.
   */
  onLoginProgress(callback: (progress: AuthLoginProgress) => void): () => void
  /** Cancel an in-progress login. No-op when no login is in flight. */
  cancelLogin(): Promise<void>
  /** Revokes the stored session and clears it from safeStorage. */
  logout(): Promise<void>
  /**
   * Returns the currently authenticated user, or `null` when no session is
   * stored or the session has expired. Never throws for network/auth errors.
   */
  getUser(): Promise<AuthUser | null>

  // GitHub App installation

  /** Fetches the GitHub App installation URL from the backend. */
  getInstallUrl(): Promise<{ url: string }>
  /** Lists all repositories known to this Adamant deployment. */
  listRepositories(): Promise<{ repositories: GithubRepository[] }>
  /**
   * Opens the GitHub App installation page and polls until a new repository
   * ID appears relative to the provided snapshot. Resolves on detection,
   * rejects with a renderer-safe error message on timeout or permanent failure.
   */
  startInstallPoll(args: GithubInstallPollArgs): Promise<void>
  /** Cancels any in-flight install poll for this window. */
  cancelInstallPoll(): Promise<void>
  /** Persists the user's choice to defer the wizard. */
  dismissOnboarding(): Promise<void>
  /**
   * Returns the combined onboarding status (repo presence + dismissal flag).
   * Never throws.
   */
  checkOnboarding(): Promise<OnboardingStatus>
  /**
   * Subscribe to install-poll progress events. Returns an unsubscribe function.
   */
  onInstallProgress(callback: (progress: GithubInstallProgress) => void): () => void
}

declare global {
  interface Window {
    adamant: AdamantApi
  }
}
