/**
 * The contract between the Electron main process and the renderer.
 *
 * Both sides import from here, so a channel rename or a payload change is a
 * type error rather than a runtime surprise. Nothing in this package may
 * import `electron` — it is bundled into the renderer as well.
 */

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
  AuthStatus: 'auth:status',
  AuthStartGithub: 'auth:start-github',
  AuthCancel: 'auth:cancel',
  AuthSignOut: 'auth:sign-out',
  AuthChanged: 'auth:changed',
  RunsList: 'runs:list',
  RunsGet: 'runs:get',
  RunsCreate: 'runs:create',
  ReposList: 'repos:list',
  SettingsGet: 'settings:get',
  SettingsSetAutoMerge: 'settings:set-auto-merge',
  ActivitySubscribe: 'activity:subscribe',
  ActivityUnsubscribe: 'activity:unsubscribe',
  ActivityEvent: 'activity:event',
  GetLocalSettings: 'app:get-local-settings',
  SetLocalSettings: 'app:set-local-settings',
  SetChromeColors: 'window:set-chrome-colors',
  CheckApiHealth: 'app:check-api-health',
  GetResourceUsage: 'app:get-resource-usage',
  SetPreventSleep: 'app:set-prevent-sleep',
  GetLogTail: 'app:get-log-tail',
  RevealLogFile: 'app:reveal-log-file',
  ProvidersDetect: 'providers:detect',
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

/** Mirrors `RunStatusSchema` in contract/src/index.ts. */
export type RunStatus =
  | 'queued'
  | 'running'
  | 'report_only'
  | 'awaiting_hitl'
  | 'changes_requested'
  | 'publishing'
  | 'succeeded'
  | 'aborted'
  | 'failed'

/** Mirrors `RunSummarySchema`. */
export interface RunSummary {
  id: string
  repositoryId: string
  sourceSha: string
  targetBranch: string
  status: RunStatus
  version: number
  createdAt: string
  updatedAt: string
}

/** Mirrors `AuditEventSchema`. */
export interface AuditEvent {
  id: string
  runId: string | null
  eventType: string
  payload: Record<string, unknown>
  actorUserId: string | null
  createdAt: string
}

/** Mirrors `RunDetailSchema` (GET /runs/:id). */
export interface ApiRunDetail {
  run: RunSummary
  auditEvents: AuditEvent[]
}

/** Mirrors `GithubRepositorySchema`. */
export interface Repository {
  id: string
  owner: string
  name: string
  defaultBranch: string
}

/** GET /auth/me's `user`. */
export interface ApiUser {
  id: string
  username: string
  email: string | null
  providers: string[]
}

/** Mirrors `UserSettingsSchema`. */
export interface UserSettings {
  autoMerge: boolean
}

/**
 * Where sign-in stands. The session token never appears here: main keeps it,
 * and the renderer only learns who is signed in.
 */
export type AuthStatus =
  | { state: 'signed-out'; apiUrl: string; error?: string }
  | { state: 'pending'; apiUrl: string; userCode: string; verificationUrl: string }
  | { state: 'signed-in'; apiUrl: string; user: ApiUser }

/** One event from GET /activity, relayed by main. */
export interface ActivityMessage {
  id: string
  type: string
  data: Record<string, unknown>
}

export interface CreateRunRequest {
  repositoryId: string
  sourceSha: string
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
 * The renderer's persisted stores, each saved by main as one serialized value in a JSON file in
 * `userData`. Main refuses any other key, so the renderer cannot grow the file without bound.
 */
export const LOCAL_SETTINGS_KEYS = [
  'adamant:settings',
  'adamant:theme-library',
  'adamant:keybindings',
  'adamant:side-tab-strip',
  'adamant:layout',
  'adamant:tabs',
  'adamant:title-bar-drag',
  'adamant:command-palette',
  'adamant:settings-section',
  'adamant:heal-reads',
  'adamant:session',
] as const

export type LocalSettingsKey = (typeof LOCAL_SETTINGS_KEYS)[number]

/** Largest serialized value main stores for one key (custom themes are the big ones). */
export const LOCAL_SETTING_MAX_LENGTH = 512 * 1024

/** Every saved store, keyed by `LocalSettingsKey`, as zustand's `persist` serialized it. */
export type LocalSettingsSnapshot = Partial<Record<LocalSettingsKey, string>>

/**
 * Colours the renderer's theme resolves to, pushed to main so the window's native parts match:
 * the Windows and Linux title-bar overlay, the background Chromium clears to on reload, and the
 * `backgroundColor` the next launch opens with.
 */
export interface ChromeColors {
  /** The title band's fill, e.g. `#0b0b0d` or `rgb(11, 11, 13)`. */
  color: string
  symbolColor: string
  themeSource: 'system' | 'light' | 'dark'
}

/** Whether the Adamant API answered GET /health, and how fast. */
export interface ApiHealth {
  ok: boolean
  latencyMs: number | null
  /** Safe to show; set when `ok` is false. */
  error: string | null
  checkedAt: string
}

/** What the desktop app itself is using, summed over Electron's processes. */
export interface ResourceUsage {
  /** Percent of one core, so it can pass 100 on a busy multi-core machine. */
  cpuPercent: number
  memoryBytes: number
  processCount: number
}

/** The tail of main's log file, for Settings ▸ Diagnostics. */
export interface LogTail {
  path: string
  lines: string[]
}

export const PROVIDER_IDS = ['claude', 'codex', 'cursor'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

/**
 * A coding-agent CLI on this machine. Detection only looks for the binary; signing in, models
 * and usage limits belong to the Providers settings (a later ticket).
 */
export interface DetectedProvider {
  id: ProviderId
  installed: boolean
  /** Where the binary was found, or null. */
  path: string | null
}

/** The surface `preload` exposes on `window.adamant`. */
export interface AdamantApi {
  getAppInfo(): Promise<AppInfo>

  getAuthStatus(): Promise<AuthStatus>
  /** Opens GitHub in the system browser; resolves once the login is waiting there. */
  startGithubSignIn(): Promise<AuthStatus>
  cancelSignIn(): Promise<AuthStatus>
  signOut(): Promise<AuthStatus>
  /** Called whenever sign-in changes; returns an unsubscribe function. */
  onAuthChanged(callback: (status: AuthStatus) => void): () => void

  listRuns(): Promise<RunSummary[]>
  getRun(id: string): Promise<ApiRunDetail>
  createRun(request: CreateRunRequest): Promise<RunSummary>
  listRepositories(): Promise<Repository[]>

  getSettings(): Promise<UserSettings>
  setAutoMerge(autoMerge: boolean): Promise<UserSettings>

  /** Starts relaying GET /activity; returns a function that stops it. */
  subscribeActivity(callback: (message: ActivityMessage) => void): () => void

  getLocalSettings(): Promise<LocalSettingsSnapshot>
  /** Saves one store's serialized value; `null` removes it. */
  setLocalSetting(key: LocalSettingsKey, value: string | null): Promise<void>
  setChromeColors(colors: ChromeColors): Promise<void>

  checkApiHealth(): Promise<ApiHealth>
  getResourceUsage(): Promise<ResourceUsage>
  /** Keeps the computer awake while true; main releases it on quit. */
  setPreventSleep(enabled: boolean): Promise<void>
  getLogTail(): Promise<LogTail>
  revealLogFile(): Promise<void>
  detectProviders(): Promise<DetectedProvider[]>
}

declare global {
  interface Window {
    adamant: AdamantApi
  }
}
