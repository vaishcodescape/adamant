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
}

declare global {
  interface Window {
    adamant: AdamantApi
  }
}
