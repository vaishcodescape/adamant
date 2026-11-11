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
  ProvidersUsage: 'providers:get-usage',
  AuthAvatar: 'auth:get-avatar',
  WorkspacesList: 'workspaces:list',
  WorkspacesAdd: 'workspaces:add',
  WorkspacesRemove: 'workspaces:remove',
  WorktreesList: 'worktrees:list',
  WorktreesCreate: 'worktrees:create',
  WorktreesRemove: 'worktrees:remove',
  RevealPath: 'workspaces:reveal-path',
  TraySetState: 'tray:set-state',
  TrayReady: 'tray:ready',
  TrayCommand: 'tray:command',
  ShellsList: 'terminal:list-shells',
  AppIconGet: 'app:get-icon',
  AppIconSet: 'app:set-icon',
  TerminalsList: 'terminal:list',
  TerminalCreate: 'terminal:create',
  TerminalKill: 'terminal:kill',
  TerminalRestart: 'terminal:restart',
  TerminalRename: 'terminal:rename',
  TerminalAttach: 'terminal:attach',
  TerminalDetach: 'terminal:detach',
  TerminalWrite: 'terminal:write',
  TerminalResize: 'terminal:resize',
  TerminalAck: 'terminal:ack-data',
  TerminalData: 'terminal:data',
  TerminalsChanged: 'terminal:changed',
  BrowserTabsList: 'browser:list-tabs',
  BrowserTabCreate: 'browser:create-tab',
  BrowserTabClose: 'browser:close-tab',
  BrowserTabNavigate: 'browser:navigate-tab',
  BrowserTabCommand: 'browser:command-tab',
  BrowserTabBounds: 'browser:set-tab-bounds',
  BrowserTabCapture: 'browser:capture-tab',
  BrowserTabsChanged: 'browser:tabs-changed',
  BrowserTabOpened: 'browser:tab-opened',
  WorkspaceFolderGet: 'files:get-folder',
  WorkspaceStatusGet: 'files:get-status',
  WorkspaceDiffGet: 'files:get-diff',
  WorkspaceDirectoryList: 'files:list-directory',
  WorkspaceFilesSearch: 'files:search-files',
  WorkspaceFileRead: 'files:read-file',
  WorkspaceFileReveal: 'files:reveal-file',
  WorktreeSweepGet: 'files:get-worktree-sweep',
  GithubInstallGet: 'github:get-install',
  GithubInstallOpen: 'github:open-install',
  GithubInstallationStatus: 'github:get-installation-status',
  GithubAccountRepos: 'github:list-account-repos',
  GithubAccountRepoConnect: 'github:connect-account-repo',
  NotifyShow: 'notify:show',
  NotifyReady: 'notify:ready',
  NotifyActivated: 'notify:activated',
  NotifyOpenSystemSettings: 'notify:open-system-settings',
  ChooseRepository: 'repositories:choose',
  ListLocalRepositories: 'repositories:list-local',
  StartLocalWorkflow: 'workflows:start-local',
  ListLocalWorkflows: 'workflows:list-local',
  GetLocalWorkflow: 'workflows:get-local',
  CancelLocalWorkflow: 'workflows:cancel-local',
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

/** Mirrors `SandboxVerdictSchema`. */
export type SandboxVerdict = 'pass' | 'fail' | 'timeout' | 'error'

/** Mirrors `SandboxResultSchema`: one sandbox run of a patch attempt. */
export interface SandboxResult {
  attempt: number
  verdict: SandboxVerdict
  durationMs: number | null
  createdAt: string
}

/** Mirrors `PrPublicationSchema`. `url` is https and is checked in main. */
export interface PrPublication {
  number: number
  url: string
  headSha: string | null
  /** Redacted by the API. */
  body: string | null
}

/** Mirrors `PatchFileSchema`. */
export interface PatchFile {
  path: string
  additions: number
  deletions: number
}

/** Mirrors `LatestPatchSchema`: the newest patch that passed the sandbox, redacted. */
export interface LatestPatch {
  diff: string
  truncated: boolean
  files: PatchFile[]
}

/** Mirrors `RunDetailSchema` (GET /runs/:id). */
export interface ApiRunDetail {
  run: RunSummary
  auditEvents: AuditEvent[]
  /** Oldest first. */
  sandboxResults: SandboxResult[]
  prPublication: PrPublication | null
  latestPatch: LatestPatch | null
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
  /** The stored key (`github_<login>`). Not what the account draws. */
  username: string
  /** The name on the account: the provider profile name, or the login when there is none. */
  name: string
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
  'adamant:composer',
  'adamant:resource-monitor',
  'adamant:usage',
  'adamant:heal-view',
  'adamant:workspace',
  'adamant:workspace-view',
  'adamant:terminal',
  'adamant:browser',
  'adamant:notifications',
  'adamant:providers',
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

/** One of the desktop app's own processes, as Electron's app metrics report it. */
export interface ResourceProcess {
  pid: number
  /** Electron's process type: `Browser` (main), `Tab` (renderer), `GPU`, `Utility`, ... */
  type: string
  /** What a utility process is for (e.g. `Network Service`), when Electron says. */
  name: string | null
  /** Percent of one core. */
  cpuPercent: number
  memoryBytes: number
}

/** The machine the app runs on, so a reading can be shown as a share of it. */
export interface ResourceSystem {
  cpuCount: number
  totalMemoryBytes: number
  freeMemoryBytes: number
}

/** What the desktop app itself is using, summed over Electron's processes. */
export interface ResourceUsage {
  /** Percent of one core, so it can pass 100 on a busy multi-core machine. */
  cpuPercent: number
  memoryBytes: number
  processCount: number
  /** Every process behind the totals, in the order Electron listed them. */
  processes: ResourceProcess[]
  system: ResourceSystem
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

/** One rolling limit window a CLI reported, e.g. Codex's 5-hour and weekly windows. */
export interface ProviderUsageWindow {
  /** Stable within a provider: `primary`, `secondary`. */
  key: string
  /** Ready to show: `5h limit`, `Weekly limit`. */
  label: string
  usedPercent: number
  /** Epoch milliseconds, or null when the CLI did not say. */
  resetsAt: number | null
  durationMinutes: number | null
}

/** Tokens one model has used through a CLI, as that CLI counted them. */
export interface ProviderModelUsage {
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** One day of a CLI's activity. `date` is `YYYY-MM-DD` in local time. */
export interface ProviderDailyUsage {
  date: string
  tokens: number
  messages: number | null
  sessions: number | null
}

/** Lines of code one model wrote through an editor that counts lines rather than tokens. */
export interface ProviderModelActivity {
  model: string
  lines: number
}

/** One day of AI-written lines. `date` is `YYYY-MM-DD` in local time. */
export interface ProviderDailyActivity {
  date: string
  lines: number
}

/**
 * What an editor records about the code its AI wrote, for one that keeps no token counts on
 * disk (Cursor). Lines are what the editor tracked as written by its agent or by Tab.
 */
export interface ProviderActivity {
  /** Per model, most lines first; lines from Tab, which names no model, are under `Tab`. */
  models: ProviderModelActivity[]
  /** The last 14 days, oldest first, ending today. */
  daily: ProviderDailyActivity[]
  /** Share of the added lines in the commits it scored recently that AI wrote, or null. */
  commitShare: { percent: number; commits: number } | null
}

/**
 * `ready`: there is a reading. `not-installed`: the CLI is not on this machine. `no-data`: it is
 * installed but has written nothing to read yet. `unavailable`: this CLI keeps no usage on disk
 * that Adamant can read without its credentials.
 */
export type ProviderUsageState = 'ready' | 'not-installed' | 'no-data' | 'unavailable'

/**
 * What a coding-agent CLI has recorded about its own usage on this machine. Main reads it from
 * the CLI's local state files; it never reads a credential and never calls the provider.
 */
export interface ProviderUsage {
  id: ProviderId
  state: ProviderUsageState
  /** One sentence, safe to show, when `state` is not `ready`. */
  reason: string | null
  windows: ProviderUsageWindow[]
  /** Per-model totals, largest first. Empty when the CLI keeps none. */
  models: ProviderModelUsage[]
  /** The last 14 days, oldest first. Empty when the CLI keeps none. */
  daily: ProviderDailyUsage[]
  /** AI-written lines, for an editor that counts those instead of tokens; else null. */
  activity: ProviderActivity | null
  /** When the CLI wrote the reading (epoch milliseconds), or null when unknown. */
  capturedAt: number | null
}

/** A local git repository the user added, which worktrees are created from. */
export interface Workspace {
  /** Absolute path of the repository's main checkout. */
  path: string
  /** The folder's name. */
  name: string
  /** `owner/repo` from the `origin` remote, or null when there is none. */
  remote: string | null
  /** The checked-out branch, or null when HEAD is detached. */
  branch: string | null
}

export interface Worktree {
  path: string
  /** Short branch name, or null when HEAD is detached. */
  branch: string | null
  /** Full commit SHA of HEAD. */
  head: string
  /** The workspace's own checkout rather than a linked worktree. */
  isMain: boolean
  /** Under Adamant's worktrees root, so Adamant created it and may remove it. */
  managed: boolean
  locked: boolean
  /** Git reports its directory is gone. */
  prunable: boolean
  /** Changed and untracked files, or null when git could not say. */
  dirtyCount: number | null
}

export interface WorkspaceWorktrees {
  workspace: Workspace
  worktrees: Worktree[]
  /** Safe to show; set when git could not list this workspace. */
  error: string | null
}

export interface WorktreeListing {
  /** Where Adamant creates worktrees, e.g. `~/.adamant/worktrees`. */
  root: string
  groups: WorkspaceWorktrees[]
}

export interface CreateWorktreeRequest {
  /** A workspace from `listWorkspaces`. */
  workspacePath: string
  /** The new branch, e.g. `adamant-local/brave-otter`. */
  branch: string
  /** Branch or commit to start from; null for the workspace's current HEAD. */
  baseRef: string | null
}

/** A heal in the menu-bar menu. */
export interface TrayHeal {
  runId: string
  /** "repo · short sha", as on the heal's tab. */
  title: string
  /** Where it stands, in the words the app uses: "Needs review", "Running". */
  subtitle: string
}

/** What the menu-bar icon's tooltip leads with. */
export type TrayIndicator = 'idle' | 'working' | 'attention'

/**
 * What the menu-bar menu shows. The renderer owns all of it (the heals, the sample session, the
 * API reading) and pushes it whenever it changes; main only draws it.
 */
export interface TrayState {
  /** In the order to show them. Main shows the first five and folds the rest into "More". */
  heals: TrayHeal[]
  indicator: TrayIndicator
  /** Heals waiting on the person, for the tooltip. */
  needsYouCount: number
  auth: 'signed-in' | 'signed-out' | 'signing-in'
  /** Who is signed in, e.g. "octocat (octo@example.com)"; null when nobody is. */
  account: string | null
  /** One line about the API, e.g. "API localhost:8787 · 41ms"; null to leave it out. */
  statusLine: string | null
}

/** Something chosen in the menu-bar menu that the renderer has to carry out. */
export type TrayCommand =
  | { kind: 'open-heal'; runId: string }
  | { kind: 'new-heal' }
  | { kind: 'open-history' }
  | { kind: 'open-settings' }
  | { kind: 'sign-in' }
  | { kind: 'sign-out' }

/** The app icons the user can choose between, in the order Settings shows them. */
export const APP_ICON_IDS = ['steel', 'aurora', 'chrome', 'neon', 'starburst', 'mono'] as const
export type AppIconId = (typeof APP_ICON_IDS)[number]
/** The icon the app is packaged with. */
export const DEFAULT_APP_ICON: AppIconId = 'steel'

/** A shell program found on this computer, offered in Settings and started by terminals. */
export interface DetectedShell {
  /** Stable id the renderer passes back, e.g. `zsh`; never a path the renderer made up. */
  id: string
  /** e.g. `zsh`. */
  label: string
  /** Absolute path main found it at. */
  path: string
  /** The user's login shell. */
  isDefault: boolean
}

/** How many terminals a window may hold. Main refuses the next one. */
export const TERMINAL_LIMIT = 16

export type TerminalStatus = 'running' | 'exited'

/** One terminal of this window. The shell runs in main; the renderer only draws it. */
export interface TerminalInfo {
  id: string
  /** The name the user gave it, or null to name it after its folder and program. */
  title: string | null
  /** The folder it was started in: a workspace, one of its worktrees, or the home folder. */
  launchCwd: string
  /** Where the shell is now when main can tell, else `launchCwd`. Shown, never run in. */
  cwd: string
  /** The program in the foreground, e.g. `vim`, or the shell itself at a prompt; null if unknown. */
  process: string | null
  /** The shell it runs, e.g. `zsh`. */
  shell: string
  status: TerminalStatus
  /** Set once the shell has exited. */
  exitCode: number | null
  /** The signal that ended it, when one did. */
  signal: number | null
  cols: number
  rows: number
  /** Epoch milliseconds. */
  createdAt: number
}

export interface CreateTerminalRequest {
  /**
   * Null for a new terminal. A terminal whose shell ended with the last session can be started
   * again under its old id, so the tab that showed it shows it again; main refuses an id in use.
   */
  id: string | null
  /** The name to start with; null to name it after its folder and program. */
  title: string | null
  /** A workspace from `listWorkspaces`, one of its worktrees, or the home folder; null for home. */
  cwd: string | null
  /** An `id` from `listShells`; null for the login shell. Never a path. */
  shellId: string | null
  /** Startup arguments from Settings; null for the shell's usual ones. */
  args: string[] | null
  /** Extra environment variables from Settings, added to the user's own. */
  env: Record<string, string>
  cols: number
  rows: number
}

/** What a terminal has printed so far, for a pane that is just opening. */
export interface TerminalSnapshot {
  terminal: TerminalInfo
  /** The output main still holds, oldest first. Anything older is gone. */
  data: string
  /** Where `data` ends in everything the terminal has printed. */
  endOffset: number
}

/** A batch of output from one terminal. */
export interface TerminalDataEvent {
  terminalId: string
  data: string
  /**
   * Where `data` starts in everything the terminal has printed, so a snapshot and the live
   * stream join without a gap or a repeat whichever arrives first.
   */
  offset: number
}

/** How many browser tabs a window may hold. Main refuses the next one. */
export const BROWSER_TAB_LIMIT = 8

/**
 * What a browser tab has to show. `blank`: no page yet. `page`: a page main draws over the pane.
 * `failed` and `crashed`: nothing worth drawing, so the pane shows its own notice instead.
 */
export type BrowserTabView = 'blank' | 'page' | 'failed' | 'crashed'

/**
 * One tab of the in-app browser, as main reports it. The page itself lives in a view main owns
 * and shares nothing with the app; this is all the renderer learns about it.
 */
export interface BrowserTab {
  /** Issued by main. The only way the renderer names a tab. */
  id: string
  /** The page's address, or the one being loaded. Empty for a new tab; otherwise http or https. */
  url: string
  /** The page's own title, or empty when it has none. Text from the page: show it, never run it. */
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  view: BrowserTabView
  /** Why the last load failed, safe to show. Set only while `view` is `failed`. */
  error: string | null
}

export type BrowserTabCommand = 'back' | 'forward' | 'reload' | 'stop'

/** Where a tab's page is drawn: CSS pixels from the top-left corner of the window's content. */
export interface BrowserTabBounds {
  x: number
  y: number
  width: number
  height: number
}

/** A page opened a link in a new tab, which main created beside it. */
export interface BrowserTabOpened {
  tabId: string
  /** The tab whose page asked. */
  openerId: string
  /** False for a background open (a middle or modified click), which should not take the pane. */
  foreground: boolean
}

/**
 * A folder a workspace view opens on: a registered workspace's own checkout or one of its
 * worktrees. Main answers with this only for a path it found in its own lists.
 */
export interface WorkspaceFolder {
  /** The absolute path that was asked about. */
  path: string
  /** The folder's name. */
  name: string
  /** The registered workspace this folder is, or is a worktree of. */
  workspacePath: string
  workspaceName: string
  /** A linked worktree rather than the workspace's own checkout. */
  isWorktree: boolean
  /** The checked-out branch, or null when HEAD is detached. */
  branch: string | null
  /** `owner/repo` from the `origin` remote, or null when there is none. */
  remote: string | null
}

/**
 * What happened to a changed file, as git's status letters: added, modified, deleted, renamed,
 * copied, type changed, `U` for a merge conflict and `?` for a file git does not track.
 */
export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | '?'

export interface ChangedFile {
  /** Relative to the folder, with `/` between names, as git prints it. */
  path: string
  /** Where a renamed or copied file came from. */
  previousPath: string | null
  status: ChangeStatus
  /** Lines added and removed; null for a binary file or when they were not counted. */
  additions: number | null
  deletions: number | null
}

/** A folder's uncommitted changes. A file changed in the index and on disk is in both lists. */
export interface WorkspaceStatus {
  /** Changes in the index. */
  staged: ChangedFile[]
  /** Changes on disk that are not in the index, conflicts included. */
  changed: ChangedFile[]
  untracked: ChangedFile[]
  /** A list was cut because it is too long to show. */
  truncated: boolean
}

/** Which side of the index a diff shows. `unstaged` includes untracked files. */
export type DiffScope = 'staged' | 'unstaged'

export interface WorkspaceDiffRequest {
  /** A folder `getWorkspaceFolder` accepts. */
  folder: string
  scope: DiffScope
  /** One file, relative to the folder; null for every changed file. */
  path: string | null
}

export interface WorkspaceDiff {
  /** A unified diff, as `git diff` writes it. */
  diff: string
  /** The diff passed 2 MB and was cut at a line or file boundary. */
  truncated: boolean
}

export interface DirectoryEntry {
  name: string
  /** Relative to the folder, with `/` between names. */
  path: string
  kind: 'directory' | 'file'
}

/** One level of a folder: the files git tracks or does not ignore, and the folders holding them. */
export interface DirectoryListing {
  entries: DirectoryEntry[]
  /** The directory holds more than main lists. */
  truncated: boolean
}

export interface FileSearchResult {
  /** Matching files, best first, relative to the folder. */
  paths: string[]
  /** More files matched than are listed. */
  truncated: boolean
}

/** Largest text file main reads for the file pane. */
export const WORKSPACE_FILE_MAX_BYTES = 512 * 1024

/** A file for the read-only file pane. Only `text` carries the content. */
export type WorkspaceFileContent =
  | { state: 'text'; text: string; size: number; absolutePath: string }
  | { state: 'too-large'; size: number; absolutePath: string }
  | { state: 'binary'; size: number; absolutePath: string }
  /** Listed by git but not on disk: deleted and not yet committed. */
  | { state: 'missing' }

/** One linked worktree in a sweep, with whether it is safe to remove and the evidence. */
export interface SweepEntry {
  worktree: Worktree
  workspacePath: string
  workspaceName: string
  /** The repository's default branch the worktree was compared with, or null when none was found. */
  defaultBranch: string | null
  /** Clean and already in the default branch, or its folder is gone. */
  removable: boolean
  /** One sentence, safe to show: the evidence for removing it, or why it is kept. */
  reason: string
}

/** Every linked worktree of every folder, judged for a sweep. Main checkouts are not listed. */
export interface WorktreeSweep {
  entries: SweepEntry[]
}

/** Whether the Adamant GitHub App can be installed from this app, as GET /github/install said. */
export interface GithubInstall {
  /** False when the API has no GitHub App to offer, or could not be asked. */
  available: boolean
  /** The App's URL slug on GitHub, e.g. `adamant-ci`; null when unavailable. */
  appSlug: string | null
  /** One sentence, safe to show, when `available` is false. */
  reason: string | null
}

/**
 * A repository the person can see on GitHub, not only where the App is installed.
 * `repositoryId` is the Adamant id once it is connected, and null until then.
 */
export interface GithubAccountRepo {
  id: string
  owner: string
  name: string
  private: boolean
  admin: boolean
  repositoryId: string | null
}

/** `gh` includes private repositories. `public` is the profile fallback when `gh` is unavailable. */
export interface GithubAccountRepoList {
  source: 'gh' | 'public'
  repos: GithubAccountRepo[]
  connectedError: string | null
}

/** Mirrors `GithubInstallationStatusSchema`: a repository the GitHub App is installed on. */
export interface GithubInstallationStatus {
  owner: string
  name: string
  defaultBranch: string
}

/** A notification the renderer asks the operating system to show. Main caps both texts. */
export interface DesktopNotification {
  title: string
  body: string
  /** The heal a click opens; null for one that only brings the window forward. */
  runId: string | null
}

/** A notification was clicked, and main has brought the window forward. */
export interface NotificationActivation {
  /** The heal to open, or null when the notification named none. */
  runId: string | null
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
  /** Usage each coding-agent CLI recorded locally. Reads state files only, never credentials. */
  getProviderUsage(): Promise<ProviderUsage[]>

  /** The signed-in account's avatar as a `data:` URL, or null when there is none. */
  getAvatar(): Promise<string | null>

  listWorkspaces(): Promise<Workspace[]>
  /** Opens the folder picker. Resolves null when it is cancelled; rejects for a non-git folder. */
  addWorkspace(): Promise<Workspace | null>
  /** Forgets the workspace. Nothing on disk is touched. */
  removeWorkspace(path: string): Promise<void>
  listWorktrees(): Promise<WorktreeListing>
  createWorktree(request: CreateWorktreeRequest): Promise<Worktree>
  /** Removes a worktree Adamant created. Refuses one with uncommitted changes. */
  removeWorktree(path: string): Promise<void>
  /** Shows a known workspace or worktree in the file manager. */
  revealPath(path: string): Promise<void>

  /** Replaces what the menu-bar menu shows. */
  setTrayState(state: TrayState): Promise<void>
  /** Called for each command chosen in the menu-bar menu; returns an unsubscribe function. */
  onTrayCommand(callback: (command: TrayCommand) => void): () => void

  getAppIcon(): Promise<AppIconId>
  /**
   * Changes the Dock icon (macOS) or the window and taskbar icon (Windows, Linux) now, and
   * remembers the choice for the next launch.
   */
  setAppIcon(id: AppIconId): Promise<AppIconId>

  /** The shell programs on this computer. Read-only; main detects them. */
  listShells(): Promise<DetectedShell[]>

  /** This window's terminals, oldest first. */
  listTerminals(): Promise<TerminalInfo[]>
  /** Starts a shell. Main picks the program and checks the folder; rejects at `TERMINAL_LIMIT`. */
  createTerminal(request: CreateTerminalRequest): Promise<TerminalInfo>
  /** Ends the shell if it is still running, and removes the terminal. */
  killTerminal(terminalId: string): Promise<void>
  /** Starts an exited terminal's shell again, in the folder it was started in. */
  restartTerminal(terminalId: string): Promise<TerminalInfo>
  /** Names the terminal; null or blank goes back to its folder and program. */
  renameTerminal(terminalId: string, title: string | null): Promise<TerminalInfo>
  /** Starts sending this terminal's output; resolves with what it has printed so far. */
  attachTerminal(terminalId: string): Promise<TerminalSnapshot>
  /** Stops sending this terminal's output. The shell keeps running and main keeps its output. */
  detachTerminal(terminalId: string): void
  /** Keystrokes and pasted text for the shell. */
  writeTerminal(terminalId: string, data: string): void
  resizeTerminal(terminalId: string, cols: number, rows: number): void
  /** Says how much output has been drawn, so main can hold back a shell that outruns the window. */
  ackTerminalData(terminalId: string, length: number): void
  /** Called for each batch of output from an attached terminal; returns an unsubscribe function. */
  onTerminalData(callback: (event: TerminalDataEvent) => void): () => void
  /** Called with the whole list whenever a terminal starts, ends or is renamed. */
  onTerminalsChanged(callback: (terminals: TerminalInfo[]) => void): () => void

  /** This window's browser tabs, oldest first. */
  listBrowserTabs(): Promise<BrowserTab[]>
  /** Opens a tab on a URL or a host, or a blank one for null. Rejects at `BROWSER_TAB_LIMIT`. */
  createBrowserTab(address: string | null): Promise<BrowserTab>
  closeBrowserTab(tabId: string): Promise<void>
  /** Loads a URL or a host such as `localhost:3000`. Rejects anything that is not http or https. */
  navigateBrowserTab(tabId: string, address: string): Promise<BrowserTab>
  commandBrowserTab(tabId: string, command: BrowserTabCommand): Promise<void>
  /** Draws the tab's page in `bounds`, clamped to the window; null hides it. */
  setBrowserTabBounds(tabId: string, bounds: BrowserTabBounds | null): Promise<void>
  /** A still of the page as a `data:` URL, to stand in while it is hidden; null when there is none. */
  captureBrowserTab(tabId: string): Promise<string | null>
  /** Called with every tab whenever one changes; returns an unsubscribe function. */
  onBrowserTabsChanged(callback: (tabs: BrowserTab[]) => void): () => void
  /** Called when a page opens a link in a new tab; returns an unsubscribe function. */
  onBrowserTabOpened(callback: (opened: BrowserTabOpened) => void): () => void

  /** Describes a workspace or one of its worktrees. Rejects a path main does not list. */
  getWorkspaceFolder(path: string): Promise<WorkspaceFolder>
  /** Staged, changed and untracked files in a folder. Read-only: nothing is staged or refreshed. */
  getWorkspaceStatus(folder: string): Promise<WorkspaceStatus>
  getWorkspaceDiff(request: WorkspaceDiffRequest): Promise<WorkspaceDiff>
  /** One level of the folder's files; `directory` is relative, and empty for the top. */
  listWorkspaceDirectory(folder: string, directory: string): Promise<DirectoryListing>
  searchWorkspaceFiles(folder: string, query: string): Promise<FileSearchResult>
  /** Reads a file git lists in the folder. Rejects a path that leaves it, links included. */
  readWorkspaceFile(folder: string, path: string): Promise<WorkspaceFileContent>
  /** Shows a file git lists in the folder in the file manager. */
  revealWorkspaceFile(folder: string, path: string): Promise<void>
  /** Which worktrees a sweep may remove, and why the others are kept. Removes nothing. */
  getWorktreeSweep(): Promise<WorktreeSweep>

  /** Whether the GitHub App can be installed from here. A refusal is an answer, not a rejection. */
  getGithubInstall(): Promise<GithubInstall>
  /** Opens the GitHub App's install page in the browser. Main fetches the URL and checks it. */
  openGithubInstall(): Promise<void>
  /** The repository's installation, or null when the GitHub App is not installed on it. */
  getGithubInstallationStatus(owner: string, name: string): Promise<GithubInstallationStatus | null>
  /** Repositories on the signed-in person's GitHub account. The `gh` token stays in `gh`. */
  listGithubAccountRepos(): Promise<GithubAccountRepoList>
  /** Opens GitHub's install page with one listed repository already selected. */
  connectGithubAccountRepo(githubRepoId: string): Promise<void>

  /** Shows an operating-system notification. Resolves false when this system cannot show one. */
  showNotification(notification: DesktopNotification): Promise<boolean>
  /** Called when a notification is clicked; returns an unsubscribe function. */
  onNotificationActivated(callback: (activation: NotificationActivation) => void): () => void
  /** Opens the system's notification settings. Resolves false where there is no such page. */
  openNotificationSettings(): Promise<boolean>

  chooseRepository(): Promise<LocalRepository | null>
  listLocalRepositories(): Promise<LocalRepository[]>
  startLocalWorkflow(input: LocalWorkflowInput): Promise<LocalWorkflow>
  listLocalWorkflows(repositoryId: string): Promise<LocalWorkflow[]>
  getLocalWorkflow(runId: string, after?: number): Promise<LocalWorkflowSnapshot>
  cancelLocalWorkflow(runId: string): Promise<void>
}

declare global {
  interface Window {
    adamant: AdamantApi
  }
}

export interface LocalRepository {
  id: string
  path: string
  maxAgents: number
}
export interface LocalTaskSpec {
  name: string
  prompt: string
  dependsOn?: string[]
  harness?: string
}
export interface LocalWorkflowInput {
  repositoryId: string
  idempotencyKey: string
  tasks: LocalTaskSpec[]
}
export interface LocalWorkflow {
  id: string
  repositoryId: string
  baseSha: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
}
export interface LocalTask {
  id: string
  runId: string
  name: string
  prompt: string
  harness: string
  status: 'waiting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  attempt: number
  output: { summary: string; patch: string } | null
  error: string | null
}
export interface LocalWorkflowSnapshot {
  workflow: LocalWorkflow
  tasks: LocalTask[]
  events: {
    sequence: number
    taskId: string | null
    type: string
    at: number
    payload: Record<string, unknown>
  }[]
}
