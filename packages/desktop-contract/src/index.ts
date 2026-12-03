/**
 * The model and effort chosen when a heal starts. The schema lives in
 * `@adamant/contract`; these are repeated here because this package is imported
 * both by the renderer, which cannot import a `.ts` path, and by the tests,
 * which require one.
 */
export type HealEffort = 'low' | 'medium' | 'high' | 'xhigh'

import type { ProviderId } from '../../contract/src/providers.ts'

/** The coding agents a heal can run on, by API key or by CLI login, in the order it tries them. */
export { HEAL_PROVIDERS, PROVIDER_SHORT_LABELS } from '../../contract/src/providers.ts'
export type HealProvider = ProviderId

/** Mirrors `HealModelChoiceSchema`. An absent model is the provider's own default. */
export interface HealModelChoice {
  provider: HealProvider
  model?: string
  effort?: HealEffort
}

/** Mirrors `HealLimitPolicySchema`: move to the next fallback at a limit, or wait it out. */
export type HealLimitPolicy = 'fallback' | 'wait'

export const MAX_HEAL_FALLBACKS = 3

/** Mirrors `HealModelSettingsSchema`. An absent provider is the first one the worker can run. */
export interface HealModelSettings {
  provider?: HealProvider
  model?: string
  effort?: HealEffort
  /** Tried in order when the chosen provider is limited or cannot run. */
  fallbacks?: HealModelChoice[]
  onLimit?: HealLimitPolicy
}

export interface HealModelOption {
  id: string
  label: string
  efforts: HealEffort[]
}

export type ProviderUnavailableReason =
  | 'not_installed'
  | 'signed_out'
  | 'subscription_expired'
  | 'worker_unconfigured'
  | 'invalid_key'
  | 'rate_limited'

/** Mirrors `HealProviderCatalogSchema`. */
export interface HealProviderCatalog {
  provider: HealProvider
  available: boolean
  /** `api`: a model API key in the worker's agent loop. `cli`: the provider's CLI on its login. */
  transport?: 'api' | 'cli'
  /** The credential it runs on, e.g. "Claude Code login". */
  via?: string
  reason?: string
  reasonCode?: ProviderUnavailableReason
  /** ISO time a usage limit the worker hit on it resets, while it holds. */
  limitedUntil?: string
  models: HealModelOption[]
}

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
  AuthDeleteAccount: 'auth:delete-account',
  AuthChanged: 'auth:changed',
  RunsList: 'runs:list',
  RunsListPage: 'runs:list-page',
  RunsGet: 'runs:get',
  RunsCreate: 'runs:create',
  RunsStop: 'runs:stop',
  RunsResume: 'runs:resume',
  RunsHitl: 'runs:hitl',
  RunsEscalate: 'runs:escalate',
  HealModels: 'runs:models',
  RepositoryActivity: 'repos:activity',
  RepositoryCommitGet: 'repos:commit-get',
  RepositoryPullRequestGet: 'repos:pull-request-get',
  RepositoryPullRequestMerge: 'repos:pull-request-merge',
  RepositoryFolderOpen: 'repos:folder-open',
  RepositoryHealSettingsGet: 'repos:heal-settings-get',
  RepositoryHealSettingsSet: 'repos:heal-settings-set',
  RepositoryHealSettingsList: 'repos:heal-settings-list',
  RepositoryHealStopAll: 'repos:heal-stop-all',
  RepositoryVulnerabilitiesGet: 'repos:vulnerabilities-get',
  RepositoryVulnerabilityFix: 'repos:vulnerability-fix',
  RepositoryVulnerabilityScan: 'repos:vulnerability-scan',
  RepositoryConflictsGet: 'repos:conflicts-get',
  RepositoryConflictResolve: 'repos:conflict-resolve',
  RepositoryConflictSettingsGet: 'repos:conflict-settings-get',
  RepositoryConflictSettingsSet: 'repos:conflict-settings-set',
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
  SystemWake: 'app:system-wake',
  GetHardwareAcceleration: 'app:get-hardware-acceleration',
  SetHardwareAcceleration: 'app:set-hardware-acceleration',
  GetLogTail: 'app:get-log-tail',
  RevealLogFile: 'app:reveal-log-file',
  ProvidersDetect: 'providers:detect',
  ProvidersUsage: 'providers:get-usage',
  SlashCommandsList: 'agent:list-commands',
  ProvidersModels: 'providers:list-models',
  ProviderProfilesList: 'providers:list-profiles',
  ProviderProfilesChanged: 'providers:profiles-changed',
  ProviderProfileAdd: 'providers:add-profile',
  ProviderProfileSignIn: 'providers:sign-in-profile',
  ProviderProfileSubmitCode: 'providers:submit-sign-in-code',
  ProviderProfileCancelSignIn: 'providers:cancel-sign-in',
  ProviderProfileSetApiKey: 'providers:set-api-key',
  ProviderProfileUpdate: 'providers:update-profile',
  ProviderProfileRemove: 'providers:remove-profile',
  ProviderProfileSelect: 'providers:select-profile',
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
  WorkspaceFileWrite: 'files:write-file',
  WorkspaceWatch: 'files:watch',
  WorkspaceUnwatch: 'files:unwatch',
  WorkspaceFilesChanged: 'files:changed',
  WorkspaceDirectoryCreate: 'files:create-directory',
  WorkspacePathMove: 'files:move-path',
  WorkspacePathTrash: 'files:trash-path',
  GitStage: 'git:stage',
  GitUnstage: 'git:unstage',
  GitUndoChanges: 'git:undo-changes',
  GitHunk: 'git:hunk',
  GitCommit: 'git:commit',
  GitBranches: 'git:branches',
  GitSwitchBranch: 'git:switch-branch',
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
  PerformanceScanGet: 'performance:get-scan',
  PerformanceScanStart: 'performance:start-scan',
  PerformanceScanCancel: 'performance:cancel-scan',
  AgentPromptGet: 'agent:get-prompt',
  AgentPromptStart: 'agent:start-prompt',
  AgentPromptCancel: 'agent:cancel-prompt',
  AgentApprovalRequest: 'agent:approval-request',
  AgentApprovalRespond: 'agent:approval-respond',
  AgentTasksStart: 'agent:start-tasks',
  AgentTasksGet: 'agent:get-tasks',
  AgentTasksCancel: 'agent:cancel-tasks',
  AgentAttachmentsPick: 'agent:pick-attachments',
  AgentAttachmentAdd: 'agent:add-attachment',
  AgentAttachmentRemove: 'agent:remove-attachment',
  MicrophoneRequest: 'app:request-microphone',
  VoiceTranscribe: 'app:transcribe-voice',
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

/** Mirrors `RunKindSchema` in contract/src/index.ts. */
export type RunKind = 'ci' | 'cd' | 'security' | 'conflict'

export type RunWorkerState = 'active' | 'expired' | 'unclaimed'

export interface RunWorkerLease {
  state: RunWorkerState
  leaseOwner: string | null
  leaseGeneration: number
  leasedUntil: string | null
  heartbeatAt: string | null
  recoveryCount: number
  hasUntestedCandidate: boolean
}

export interface RunTriageEvidence {
  id: string
  category: string | null
  reasonCode: string | null
  filePath: string | null
  lineNumber: number | null
  parsedError: string | null
  failingTests: string[]
  createdAt: string
}

export interface PatchAttemptSummary {
  id: string
  attemptNumber: number
  candidateHash: string
  outcome: 'pending' | 'passed' | 'failed' | 'error'
  failureReason: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export type HitlDecisionAction = 'approve' | 'request_changes' | 'abort'

export interface HitlDecisionRecord {
  id: string
  action: HitlDecisionAction
  reason: string | null
  decidedByUserId: string
  decidedAt: string
  runVersion: number
  candidateHash: string | null
  baseSha: string | null
}

export interface RunUsageSummary {
  models: {
    provider: string
    model: string | null
    transport: string | null
    requests: number
    inputTokens: number
    cachedTokens: number
    outputTokens: number
    reasoningTokens: number
    durationMs: number | null
  }[]
  totals: {
    requests: number
    inputTokens: number
    cachedTokens: number
    outputTokens: number
    reasoningTokens: number
    durationMs: number
  }
  tools: {
    totalCalls: number
    failedCalls: number
    byTool: { toolName: string; count: number; failedCount: number }[]
  }
  cost: {
    status: 'unavailable' | 'partial' | 'estimated'
    currency: 'USD' | null
    amountUsd: number | null
    methodology: string
  }
}

export interface RunEvidenceSummary {
  testedChecks: string[]
  untestedNote: string | null
  uncertainItems: string[]
  limitations: string[]
  escalationReason: string | null
  cancellationReason: string | null
  failureReason: string | null
}

export interface RunListQuery {
  status?: RunStatus[]
  repositoryId?: string
  q?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface RunListPage {
  runs: RunSummary[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface RunControlRequest {
  expectedVersion?: number
  reason?: string
}

export interface EscalateRunRequest {
  reason: string
  expectedVersion?: number
}

export interface HitlDecisionRequest {
  action: HitlDecisionAction
  reason?: string
  expectedVersion?: number
}

export interface HitlDecisionResult {
  decisionId: string
  action: HitlDecisionAction
  runId: string
}

/** Mirrors `RunSummarySchema`. */
export interface RunSummary {
  id: string
  repositoryId: string
  sourceSha: string
  targetBranch: string
  status: RunStatus
  kind?: RunKind
  execution?: 'worker' | 'local'
  version: number
  createdAt: string
  updatedAt: string
  /** The heal's pull request, once it opened one. */
  prNumber?: number
  prUrl?: string
  sandboxVerdict?: SandboxVerdict
  attempts?: number
  recoveryCount?: number
  workerState?: RunWorkerState
  hasUntestedCandidate?: boolean
  escalationReason?: string | null
  failureReason?: string | null
  cancellationReason?: string | null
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
  candidateHash?: string | null
  baseSha?: string | null
  commands?: string[]
  exitCode?: number | null
  artifactRef?: string | null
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

export type ObservabilityStage =
  | 'intake'
  | 'authorization'
  | 'reproduction'
  | 'generation'
  | 'validation'
  | 'recovery'
  | 'lease'
  | 'cancellation'
  | 'evidence'
  | 'git'
  | 'publication'
  | 'failure'

export type CanonicalLifecycleEventType =
  | 'incident.received'
  | 'repository.authorized'
  | 'repository.denied'
  | 'baseline.reproduction_started'
  | 'baseline.reproduced'
  | 'baseline.not_reproduced'
  | 'baseline.unfixable'
  | 'candidate.generation_started'
  | 'candidate.generated'
  | 'candidate.rejected'
  | 'validation.started'
  | 'validation.passed'
  | 'validation.failed'
  | 'validation.interrupted'
  | 'recovery.reclaimed'
  | 'recovery.resumed'
  | 'recovery.deferred'
  | 'lease.acquired'
  | 'lease.renewed'
  | 'lease.expired'
  | 'lease.released'
  | 'lease.fenced'
  | 'run.cancelled'
  | 'run.escalated'
  | 'evidence.generated'
  | 'evidence.recorded'
  | 'git.operation'
  | 'git.commit_created'
  | 'git.pushed'
  | 'git.remote_diverged'
  | 'pr.opened'
  | 'pr.updated'
  | 'pr.reconciled'
  | 'pr.merged'
  | 'pr.awaiting_review'
  | 'pr.publication_failed'
  | 'run.failed'

export type FailureCategory =
  | 'infrastructure'
  | 'reproduction'
  | 'generation'
  | 'validation'
  | 'security'
  | 'authorization'
  | 'git'
  | 'github'
  | 'recovery'
  | 'cancellation'
  | 'unclassified'

export type TimelineProvenance = 'recorded_event' | 'inferred_state'

export interface CanonicalTimelineEntry {
  id: string
  occurredAt: string
  sequence: number
  stage: ObservabilityStage
  canonicalType: CanonicalLifecycleEventType
  rawType: string
  summary: string
  provenance: TimelineProvenance
  correlationId: string | null
  attemptNumber: number | null
  failureCategory: FailureCategory | null
}

export interface LeaseObservabilityEntry {
  occurredAt: string
  transition: 'acquired' | 'renewed' | 'expired' | 'reclaimed' | 'fenced' | 'released'
  workerId: string | null
  leaseGeneration: number | null
  recoveryCount: number | null
  detail: string | null
}

export type ValidationCompleteness = 'complete' | 'partial' | 'unknown'

export interface ValidationTelemetrySummary {
  stages: string[]
  total: number | null
  passed: number | null
  failed: number | null
  skipped: number | null
  durationMs: number | null
  environment: string | null
  completeness: ValidationCompleteness
  failureSummary: string | null
}

export interface GitPublicationTelemetry {
  branch: string | null
  patchApplied: boolean
  commitCreated: boolean
  pushedHeadSha: string | null
  remoteReconciled: boolean
  prNumber: number | null
  prUrl: string | null
  operations: string[]
  failures: string[]
}

export interface FailureClassification {
  category: FailureCategory
  confidence: 'high' | 'medium' | 'low'
  uncertain: boolean
  summary: string | null
  evidenceSources: string[]
}

export interface RunObservabilitySummary {
  correlationId: string | null
  timeline: CanonicalTimelineEntry[]
  leaseEvents: LeaseObservabilityEntry[]
  validation: ValidationTelemetrySummary
  gitPublication: GitPublicationTelemetry
  failureClassification: FailureClassification | null
  modelRetries: number
  modelFailureClass: string | null
}

/** Mirrors `RunDetailSchema` (GET /runs/:id). */
export interface ApiRunDetail {
  run: RunSummary
  auditEvents: AuditEvent[]
  /** Oldest first. */
  sandboxResults: SandboxResult[]
  prPublication: PrPublication | null
  latestPatch: LatestPatch | null
  worker?: RunWorkerLease
  triage?: RunTriageEvidence | null
  patchAttempts?: PatchAttemptSummary[]
  hitlDecisions?: HitlDecisionRecord[]
  usage?: RunUsageSummary
  evidenceSummary?: RunEvidenceSummary
  observability?: RunObservabilitySummary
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
  /** GitHub login used to confirm account deletion. Absent when this account has none. */
  githubLogin?: string
  githubAccountIds?: string[]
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
  modelSettings?: HealModelSettings
  execution?: 'worker' | 'local'
  repoPath?: string
}

export interface PublishLocalRunInput {
  patch: string
  candidateHash: string
  diagnosis?: string
  plan?: string
}

export interface IngestAuditEvent {
  eventType: string
  payload: Record<string, unknown>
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
  'adamant:hidden-heals',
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
  'adamant:performance',
  'adamant:onboarding',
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

/** The GPU setting as saved, and what this launch is running with; they differ until a restart. */
export interface HardwareAcceleration {
  saved: boolean
  active: boolean
}

/** The tail of main's log file, for Settings ▸ Diagnostics. */
export interface LogTail {
  path: string
  lines: string[]
}

export { PROVIDER_IDS, type ProviderId } from '../../contract/src/providers.ts'

/**
 * A coding-agent CLI on this machine. Detection only looks for the binary; signing in and the
 * model lists belong to the provider accounts below.
 */
export interface DetectedProvider {
  id: ProviderId
  installed: boolean
  /** Where the binary was found, or null. */
  path: string | null
}

/** Every effort level a CLI takes, lowest first. A model lists the ones it accepts. */
export const PROVIDER_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ProviderEffort = (typeof PROVIDER_EFFORTS)[number]

/** One model a CLI offers the signed-in account, read from the CLI itself. */
export interface ProviderModel {
  /** What `--model` takes. Empty for "whatever the CLI is configured with". */
  id: string
  label: string
  description: string
  /** Empty when the model has no effort setting. */
  efforts: ProviderEffort[]
}

export interface ProviderModelList {
  providerId: ProviderId
  /** The account the list was read for; null is the Terminal account. */
  profileId: string | null
  models: ProviderModel[]
  /** Why the CLI's list could not be read. The models are then the built-in fallback. */
  error: string | null
}

/** Who an account is signed in as, as the CLI reports it. */
export interface ProviderAccountIdentity {
  email: string | null
  plan: string | null
  organization: string | null
}

/**
 * A sign-in in progress. Claude Code opens the browser itself and can take a pasted code; Codex
 * prints a device code to enter on its page.
 */
export type ProviderSignIn =
  | { state: 'idle' }
  | {
      state: 'waiting'
      url: string | null
      code: string | null
      acceptsCode: boolean
      startedAt: number
    }
  | { state: 'failed'; message: string }

/**
 * An account a provider's CLI runs as. The Terminal account (id null) is whatever the CLI is
 * signed in to on its own; Cursor has none. A managed account has its own config folder, or for
 * Cursor its own API key, which never crosses to the renderer.
 */
export interface ProviderProfile {
  id: string | null
  providerId: ProviderId
  label: string
  kind: 'ambient' | 'managed'
  auth: 'oauth' | 'api-key'
  enabled: boolean
  /** Null when it could not be checked. */
  signedIn: boolean | null
  identity: ProviderAccountIdentity | null
  accentColor: string
  signIn: ProviderSignIn
}

export interface ProviderProfilesSnapshot {
  profiles: ProviderProfile[]
  /** The account each provider runs as; null is the Terminal account, or for Cursor no account. */
  selected: Record<ProviderId, string | null>
}

export interface ProviderProfilePatch {
  label?: string
  enabled?: boolean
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
  /** OpenRouter credits in USD; no percentage is implied when the key has no hard limit. */
  credits?: { used: number; limit: number | null; remaining: number | null }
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
  /**
   * The windows were read from the account just now, through the CLI's own usage command,
   * rather than from what the CLI last wrote to disk. False for a local reading.
   */
  live: boolean
  /** The subscription the account is on, as the provider names it (`Plus`, `Pro`), or null. */
  plan: string | null
}

/** `force`: read the account's limits again now rather than within the cooldown. */
export interface ProviderUsageOptions {
  force?: boolean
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
  /**
   * The branch this one was created from, when git's reflog still says so. Null for the main
   * checkout, and for a branch created from HEAD or a commit, which name no branch.
   */
  sourceBranch: string | null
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
  /** Its local branches, sorted, for a new worktree to start from or check out. */
  branches: string[]
  /** Its remote-tracking branches, e.g. `origin/main`, sorted, to start a new branch from. */
  remoteBranches: string[]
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
  /** The new branch, e.g. `adamant-local/brave-otter`, or with `existing` the branch to check out. */
  branch: string
  /** Branch or commit to start from; null for the workspace's current HEAD. Unused with `existing`. */
  baseRef: string | null
  /**
   * `new` (the default) makes `branch` from `baseRef`. `existing` checks out a branch that is
   * already there, as it is, with no new branch.
   */
  checkout?: WorktreeCheckout
  /**
   * Copy the folder's uncommitted and untracked changes into the new worktree, leaving them in
   * the folder too. Only for a new branch from the current HEAD, where they apply cleanly.
   */
  carryChanges?: boolean
}

export type WorktreeCheckout = 'new' | 'existing'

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
 * What the menu-bar menu shows. The renderer owns all of it (the heals, the account, the API
 * reading) and pushes it whenever it changes; main only draws it.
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

/** Largest text main writes for one save: an edited file may outgrow what it was read at. */
export const WORKSPACE_FILE_WRITE_MAX_BYTES = 4 * 1024 * 1024

/**
 * A file for the file pane. Only `text` carries the content. `revision` is the SHA-256 of the
 * bytes on disk, the version a save must name so it never overwrites a change it has not seen.
 * `editable` is false when the bytes are not valid UTF-8: saving the decoded text would change
 * bytes nobody edited.
 */
export type WorkspaceFileContent =
  | {
      state: 'text'
      text: string
      size: number
      absolutePath: string
      revision: string
      editable: boolean
    }
  | { state: 'too-large'; size: number; absolutePath: string }
  | { state: 'binary'; size: number; absolutePath: string }
  /** Listed by git but not on disk: deleted and not yet committed. */
  | { state: 'missing' }

/**
 * One save. `expectedRevision` is the revision the text was edited from; null creates a file
 * that must not exist yet. Main writes only while the disk still holds that revision.
 */
export interface WorkspaceFileWrite {
  folder: string
  path: string
  text: string
  expectedRevision: string | null
}

/**
 * `conflict` means the file changed (or appeared, or went) since `expectedRevision`: nothing was
 * written, and `currentRevision` is what is there now (null: no file). A save whose text is
 * already on disk is `saved`, so a retried save is harmless.
 */
export type WorkspaceFileWriteResult =
  | { status: 'saved'; revision: string; size: number }
  | { status: 'conflict'; currentRevision: string | null }

/**
 * What changed on disk in a watched folder since the last batch. `paths` are relative, with `/`
 * between names, and may name files or directories, created, changed or removed alike: the
 * renderer reads each again rather than trusting what kind of change it was. `git` is set when
 * the repository's own state moved (index, HEAD, refs). `overflow` means too much changed to
 * list, or the watcher could not say what: read the whole folder again.
 */
export interface WorkspaceFilesChange {
  folder: string
  paths: string[]
  git: boolean
  overflow: boolean
}

/** One hunk of a file's diff, as the diff pane parsed it, to stage or unstage on its own. */
export interface GitHunk {
  oldStart: number
  newStart: number
  lines: Array<{ kind: 'context' | 'add' | 'del' | 'meta'; text: string }>
}

/**
 * Stage a hunk of the unstaged diff (`unstaged`), or take a hunk of the staged diff back out of
 * the index (`staged`). Only the index changes; the file on disk is never touched.
 */
export interface GitHunkRequest {
  folder: string
  path: string
  scope: DiffScope
  hunk: GitHunk
}

export interface GitCommitResult {
  /** The new commit's short id. */
  commit: string
  /** Its first line. */
  summary: string
}

export interface GitBranch {
  name: string
  current: boolean
  /** The branch it tracks, like `origin/main`, or null. */
  upstream: string | null
  ahead: number
  behind: number
}

export interface GitBranches {
  /** The checked-out branch, or null on a detached HEAD. */
  current: string | null
  branches: GitBranch[]
}

/** Whether main is watching the folder; false means it could not, and the renderer polls. */
export interface WorkspaceWatchResult {
  watching: boolean
}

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
  /**
   * Deletes the signed-in account after the GitHub username matches, and clears provider keys
   * and usage kept on this computer.
   */
  deleteAccount(githubLogin: string): Promise<AuthStatus>
  /** Called whenever sign-in changes; returns an unsubscribe function. */
  onAuthChanged(callback: (status: AuthStatus) => void): () => void

  listRuns(): Promise<RunSummary[]>
  listRunsPage(query?: RunListQuery): Promise<RunListPage>
  getRun(id: string): Promise<ApiRunDetail>
  createRun(request: CreateRunRequest): Promise<RunSummary>
  /** Stops a queued or running heal; it publishes nothing more. */
  stopRun(id: string, options?: RunControlRequest): Promise<RunSummary>
  /** Puts a stopped or failed heal back in the queue as the same run, to carry on from where it was. */
  resumeRun(id: string, options?: RunControlRequest): Promise<RunSummary>
  /** Escalates an active or waiting run to `awaiting_hitl` with a maintainer reason. */
  escalateRun(id: string, request: EscalateRunRequest): Promise<RunSummary>
  /** Records an authorized HITL decision (`approve`, `request_changes`, `abort`). */
  hitlDecision(id: string, request: HitlDecisionRequest): Promise<HitlDecisionResult>
  listHealModels(): Promise<HealProviderCatalog[]>
  getRepositoryActivity(repositoryId: string): Promise<RepositoryActivity>
  /** One commit of a connected repository with its diff, read through the user's `gh`. */
  getRepositoryCommit(repositoryId: string, sha: string): Promise<CommitDetail>
  /** One pull request with its description, commits, checks and diff. */
  getPullRequest(repositoryId: string, number: number): Promise<PullRequestDetail>
  /**
   * Merges a pull request as the user, through their `gh`. Refuses unless the head is still
   * `headSha`, so what merges is what was reviewed. Adamant's own fix branches are refused: they
   * merge through their heal review, after a passing sandbox result.
   */
  mergePullRequest(
    repositoryId: string,
    number: number,
    method: MergeMethod,
    headSha: string,
  ): Promise<void>
  /**
   * The repository's folder on this computer: a saved one, else a clone found in the usual
   * code folders, else a fresh clone into a folder the user picks. Null when the picker is
   * cancelled.
   */
  openRepositoryFolder(repositoryId: string): Promise<RepositoryFolder | null>
  getRepositoryHealSettings(repositoryId: string): Promise<RepositoryHealStatus>
  setRepositoryHealSettings(
    repositoryId: string,
    settings: RepositoryHealSettings,
  ): Promise<RepositoryHealStatus>
  /** Every connected repository's healing switch, daily limit and use of it. */
  listRepositoryHealSettings(): Promise<RepositoryHealStatus[]>
  /** Switches healing off on every repository this user manages; resolves how many. */
  stopAllRepositoryHealing(): Promise<number>
  listRepositories(): Promise<Repository[]>
  getRepositoryVulnerabilities(repositoryId: string): Promise<RepositoryVulnerabilities>
  /** Queues a fresh vulnerability scan of the repository default branch. */
  scanRepositoryVulnerabilities(repositoryId: string): Promise<void>
  fixRepositoryVulnerability(
    repositoryId: string,
    findingId: string,
  ): Promise<{ runId: string; status: string }>
  /** Merge-conflict requests on this repository, the sync's own included, newest first. */
  getRepositoryConflicts(repositoryId: string): Promise<ConflictResolution[]>
  /**
   * Asks for a pull request's conflicts, or two branches', to be resolved by a heal. Resolves at
   * once with the request (`requested`); the worker then queues the heal or refuses with a reason.
   */
  resolveRepositoryConflict(
    repositoryId: string,
    request: ResolveConflictRequest,
  ): Promise<ConflictResolution>
  getRepositoryConflictSettings(repositoryId: string): Promise<ConflictSettingsStatus>
  setRepositoryConflictSettings(
    repositoryId: string,
    settings: ConflictSettings,
  ): Promise<ConflictSettingsStatus>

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
  /** Called when the computer wakes or its screen is unlocked; returns an unsubscribe. */
  onSystemWake(callback: () => void): () => void
  /** Whether the GPU draws the app: as saved, and as this launch started. Saved applies next launch. */
  getHardwareAcceleration(): Promise<HardwareAcceleration>
  setHardwareAcceleration(enabled: boolean): Promise<HardwareAcceleration>
  getLogTail(): Promise<LogTail>
  revealLogFile(): Promise<void>
  detectProviders(): Promise<DetectedProvider[]>
  /**
   * Each coding-agent CLI's usage: its account's live limits through the CLI's own usage command,
   * and what it recorded locally. Never reads a credential.
   */
  getProviderUsage(options?: ProviderUsageOptions): Promise<ProviderUsage[]>
  /**
   * The skills and custom commands a prompt can start with `/`, for this provider in this folder
   * (null: only the user's own). Read from the CLIs' skill and command folders; never a credential.
   */
  listSlashCommands(request: SlashCommandsRequest): Promise<SlashCommand[]>
  /** The models a provider's CLI offers the given account (null for the Terminal account). */
  listProviderModels(providerId: ProviderId, profileId: string | null): Promise<ProviderModelList>
  listProviderProfiles(): Promise<ProviderProfilesSnapshot>
  /** Called whenever an account or a sign-in changes; returns an unsubscribe function. */
  onProviderProfilesChanged(callback: (snapshot: ProviderProfilesSnapshot) => void): () => void
  /** Adds a managed account and, for Claude Code and Codex, starts signing it in. */
  addProviderProfile(providerId: ProviderId, label: string): Promise<ProviderProfilesSnapshot>
  signInProviderProfile(profileId: string): Promise<ProviderProfilesSnapshot>
  /** The code Claude Code's sign-in page shows, for a browser that could not hand it back. */
  submitProviderSignInCode(profileId: string, code: string): Promise<ProviderProfilesSnapshot>
  cancelProviderSignIn(profileId: string): Promise<ProviderProfilesSnapshot>
  /** A Cursor account's API key. Checked with the CLI, then kept encrypted in main. */
  setProviderApiKey(profileId: string, apiKey: string): Promise<ProviderProfilesSnapshot>
  updateProviderProfile(
    profileId: string,
    patch: ProviderProfilePatch,
  ): Promise<ProviderProfilesSnapshot>
  removeProviderProfile(profileId: string): Promise<ProviderProfilesSnapshot>
  selectProviderProfile(
    providerId: ProviderId,
    profileId: string | null,
  ): Promise<ProviderProfilesSnapshot>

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
  /**
   * Saves text into the folder only while the disk still holds the revision it was edited from.
   * Writes through a temporary file and a rename, so a reader never sees half a file.
   */
  writeWorkspaceFile(request: WorkspaceFileWrite): Promise<WorkspaceFileWriteResult>
  /** Starts telling this window about changes on disk in a folder. Counted: one call, one unwatch. */
  watchWorkspaceFolder(folder: string): Promise<WorkspaceWatchResult>
  unwatchWorkspaceFolder(folder: string): void
  onWorkspaceFilesChanged(callback: (change: WorkspaceFilesChange) => void): () => void
  /** Makes a directory in the folder, with any missing parents. Refuses one that exists. */
  createWorkspaceDirectory(folder: string, path: string): Promise<void>
  /**
   * Renames or moves a file or directory inside the folder. Refuses a target that exists, a
   * path git ignores, and moving a directory into itself.
   */
  moveWorkspacePath(folder: string, from: string, to: string): Promise<void>
  /** Moves a file or directory to the system Trash, where it can be restored. */
  trashWorkspacePath(folder: string, path: string): Promise<void>
  /** Stages files as they are on disk, deletions included. A conflicted file is marked resolved. */
  stageWorkspacePaths(folder: string, paths: string[]): Promise<void>
  /** Takes files back out of the index. Their content on disk is untouched. */
  unstageWorkspacePaths(folder: string, paths: string[]): Promise<void>
  /** Saves the listed uncommitted changes in a Git stash and restores those paths to HEAD. */
  undoWorkspaceChanges(folder: string, paths: string[]): Promise<string>
  /** Stages or unstages one hunk of a file. Only the index changes. */
  applyWorkspaceHunk(request: GitHunkRequest): Promise<void>
  /** Commits what is staged, running the repository's hooks. Refuses when nothing is staged. */
  commitWorkspace(folder: string, message: string): Promise<GitCommitResult>
  listWorkspaceBranches(folder: string): Promise<GitBranches>
  /**
   * Switches to a local branch, or makes a new one from HEAD and switches to it. Git refuses a
   * switch that would overwrite uncommitted changes, and that refusal is passed on.
   */
  switchWorkspaceBranch(folder: string, branch: string, create: boolean): Promise<void>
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

  /** The latest performance scan of a registered folder, and the folder's HEAD now. */
  getPerformanceScan(folderPath: string): Promise<PerformanceScan>
  /** Starts a read-only scan of the folder's HEAD; a scan already running is returned instead. */
  startPerformanceScan(folderPath: string): Promise<PerformanceScan>
  cancelPerformanceScan(folderPath: string): Promise<PerformanceScan>

  /** The latest Agent composer turn in a registered folder, or a specific queued message's turn. */
  getAgentPrompt(folderPath: string, messageId?: string): Promise<AgentPromptTurn>
  /** Starts one prompt on the chosen provider; a turn already running in the folder is returned. */
  startAgentPrompt(request: AgentPromptRequest): Promise<AgentPromptTurn>
  cancelAgentPrompt(folderPath: string, messageId: string): Promise<AgentPromptTurn>
  /** Fired in the renderer when a workspace turn needs a yes or no. */
  onAgentApproval(callback: (request: AgentApprovalRequest) => void): () => void
  respondAgentApproval(response: AgentApprovalResponse): Promise<void>
  /** Runs the plan a multi-task answer proposed, one task per worktree. */
  startAgentTasks(request: AgentTasksRequest): Promise<AgentTaskRun>
  getAgentTasks(folderPath: string, messageId: string): Promise<AgentTaskRun>
  cancelAgentTasks(folderPath: string, messageId: string): Promise<AgentTaskRun>

  /**
   * Opens the system file picker and keeps the chosen files for the next prompt. `room` is how
   * many more the prompt can take. Nothing chosen gives an empty batch.
   */
  pickAgentAttachments(room: number): Promise<AgentAttachmentBatch>
  /** Keeps a file the renderer already holds (pasted or dropped) for the next prompt. */
  addAgentAttachment(name: string, bytes: Uint8Array): Promise<AgentAttachment>
  /** Forgets an attachment that was taken off the prompt before it was sent. */
  removeAgentAttachment(id: string): Promise<void>

  /**
   * Asks the system for the microphone before voice input opens it. False when the user or the
   * system's privacy settings refuse it.
   */
  requestMicrophone(): Promise<boolean>
  /**
   * Turns a recording from the composer (16 kHz mono WAV, under two minutes) into text with
   * OpenRouter's speech-to-text, on the key from Settings → Providers.
   */
  transcribeVoice(recording: Uint8Array): Promise<string>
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

/** Mirrors `AgentMode` in `@adamant/contract`: how the composer asks the agent to work. */
export const AGENT_MODES = ['agent', 'plan', 'debug', 'multi-task'] as const
export type AgentMode = (typeof AGENT_MODES)[number]

export function isAgentMode(value: unknown): value is AgentMode {
  return AGENT_MODES.some((mode) => mode === value)
}

/** How closely an Agent prompt is allowed to edit the isolated snapshot. */
export const AGENT_ACCESS_MODES = ['supervised', 'auto_accept_edits', 'full_access'] as const
export type AgentAccessMode = (typeof AGENT_ACCESS_MODES)[number]

export function isAgentAccessMode(value: unknown): value is AgentAccessMode {
  return AGENT_ACCESS_MODES.some((mode) => mode === value)
}

/** What the app knows about the repository when a prompt is sent; the agent's snapshot lacks it. */
export interface AgentPromptContext {
  branch: string | null
  /** Paths changed in the user's checkout but not committed. */
  uncommitted: string[]
  failingChecks: { name: string; branch: string | null; sha: string; url: string }[]
  /** Pull requests with merge conflicts, as "#12 title". */
  conflicts: string[]
}

/** An earlier turn of the conversation, sent with a follow-up so it has something to refer to. */
export interface AgentPromptHistoryTurn {
  prompt: string
  reply: string
}

/** One Agent composer turn, run as a local-host workflow on a coding-agent CLI. */
/** A skill (a folder with a SKILL.md) or a custom command (one markdown file). */
export type SlashCommandKind = 'skill' | 'command'
/** The repository's own (`project`) or the user's, from their home or CLI config folder. */
export type SlashCommandSource = 'project' | 'user'

/** One entry of the `/` menu. Its file stays in main; sending `/name` is how it is used. */
export interface SlashCommand {
  name: string
  description: string
  /** What it takes after its name, e.g. `[issue number]`, or null. */
  argumentHint: string | null
  kind: SlashCommandKind
  source: SlashCommandSource
}

export interface SlashCommandsRequest {
  /** A folder `getWorkspaceFolder` accepts, or null for the user's own commands only. */
  folderPath: string | null
  provider: ProviderId
}

export interface AgentPromptRequest {
  model?: string
  effort?: ProviderEffort
  folderPath: string
  /** Stable id of the queued message; reused as the workflow idempotency key. */
  messageId: string
  text: string
  mode: AgentMode
  provider: ProviderId
  access: AgentAccessMode
  context?: AgentPromptContext
  history?: AgentPromptHistoryTurn[]
  /** Ids of files main is keeping for this prompt; the agent reads them in its checkout. */
  attachments?: string[]
}

/** How many files one prompt can carry, and how large each may be. Main enforces both. */
export const AGENT_ATTACHMENT_MAX_COUNT = 8
export const AGENT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024

/** A file main is keeping for a prompt. The renderer holds the id, never a path. */
export interface AgentAttachment {
  id: string
  name: string
  kind: 'image' | 'file'
  size: number
  /** A small `data:` thumbnail of an image; null for other files and unreadable images. */
  preview: string | null
}

export interface AgentAttachmentBatch {
  attachments: AgentAttachment[]
  /** One sentence per chosen file that was not kept, safe to show. */
  rejected: string[]
}

/** One thing the agent did during a turn, as the host recorded it. */
export interface AgentStep {
  /** The host's event sequence, so a step keeps its place between polls. */
  id: number
  /** Plain words for what the agent did, e.g. "Read a file". */
  label: string
  /** The tool the host reported, e.g. `edit_file` or `shell`; steps of one kind are grouped. */
  kind: string
  /** What it acted on, e.g. a path from the checkout or a command; null when not reported. */
  detail: string | null
  outcome: 'ok' | 'error'
}

/** One task of a split the agent proposed. It runs only once the person confirms the plan. */
export interface AgentPlanTask {
  name: string
  prompt: string
  dependsOn: string[]
}

/** One task of a confirmed plan, as the host runs it. */
export interface AgentTaskStatus {
  name: string
  status: 'waiting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  summary: string | null
  patch: string | null
  error: string | null
}

/** The tasks a confirmed plan started, side by side in their own worktrees. */
export interface AgentTaskRun {
  state: 'none' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  runId: string | null
  tasks: AgentTaskStatus[]
}

/** Confirms the plan the agent proposed for one message. The tasks are the ones main kept. */
export interface AgentTasksRequest {
  model?: string
  effort?: ProviderEffort
  folderPath: string
  messageId: string
  provider: ProviderId
  access: AgentAccessMode
  /** Names of proposed tasks not to run; tasks that wait on them are left out too. */
  skip?: string[]
  /** Adds a read-only task that checks every result once all of them have finished. */
  review?: boolean
}

/** An action the workspace agent wants to take. The renderer answers with allow or deny. */
export interface AgentApprovalRequest {
  id: string
  kind: 'command' | 'file-change' | 'github-write' | 'turn'
  description: string
  cwd: string
}

export interface AgentApprovalResponse {
  id: string
  decision: 'allow' | 'deny'
}

export interface AgentPromptTurn {
  state: 'none' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  runId: string | null
  messageId: string | null
  summary: string | null
  patch: string | null
  error: string | null
  /** What the agent has done so far, oldest first. Empty where the harness reports nothing live. */
  steps: AgentStep[]
  /** The split a multi-task answer proposed, if it holds a valid one. */
  plan: AgentPlanTask[] | null
}

/** Mirrors `PerfFindingSchema` in `@adamant/contract`. */
export type PerfImpact = 'critical' | 'high' | 'medium' | 'low'

export interface PerformanceFinding {
  title: string
  impact: PerfImpact
  category: string
  /** Relative to the repository root. */
  file: string
  line: number | null
  evidence: string
  fix: string
  effort: 'small' | 'medium' | 'large'
}

/**
 * A read-only scan of a folder's committed code for performance problems, ranked worst first.
 * `baseSha` is the commit it read; `headSha` is the folder's HEAD now, so a scan of an older
 * commit can be told apart.
 */
export interface PerformanceScan {
  state: 'none' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  runId: string | null
  baseSha: string | null
  headSha: string | null
  startedAt: number | null
  finishedAt: number | null
  agents: { name: string; status: LocalTask['status'] }[]
  findings: PerformanceFinding[]
  error: string | null
}

/** Mirrors `RepositoryHealSettingsSchema` in `@adamant/contract`. */
export interface RepositoryHealSettings {
  automatic: boolean
  modelSettings: HealModelSettings
  /** At most this many heals in any rolling 24 hours, 1 to `MAX_HEALS_PER_DAY_LIMIT`. */
  maxHealsPerDay: number
}

export const MAX_HEALS_PER_DAY_LIMIT = 20

/** Mirrors `RepositoryHealStatusSchema` in `@adamant/contract`. */
export interface RepositoryHealStatus extends RepositoryHealSettings {
  repositoryId: string
  healsLast24h: number
  /** ISO time the next heal may start, while the daily limit is reached; null otherwise. */
  nextHealAt: string | null
  /** Whether this user may change it: the installation's owner or installer. */
  canManage: boolean
}
/** A bounded snapshot read using the GitHub CLI, separate from Adamant's heal history. */
/** A unified diff as git prints it, cut at a line boundary when it was too long to read. */
export interface CommitDetail {
  sha: string
  message: string
  author: string
  date: string
  url: string
  parents: string[]
  diff: string
  truncated: boolean
}

export const MERGE_METHODS = ['squash', 'merge', 'rebase'] as const
export type MergeMethod = (typeof MERGE_METHODS)[number]

export function isMergeMethod(value: unknown): value is MergeMethod {
  return typeof value === 'string' && (MERGE_METHODS as readonly string[]).includes(value)
}

export type PullRequestCheckState = 'success' | 'failure' | 'pending' | 'neutral'

export interface PullRequestDetail {
  number: number
  title: string
  body: string
  author: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  draft: boolean
  headBranch: string
  baseBranch: string
  headSha: string
  mergeable: 'CONFLICTING' | 'MERGEABLE' | 'UNKNOWN'
  /** GitHub's merge state: CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, HAS_HOOKS or UNKNOWN. */
  mergeState: string
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  additions: number
  deletions: number
  changedFiles: number
  createdAt: string
  /** Oldest first, as GitHub lists them on the pull request. */
  commits: { sha: string; subject: string; body: string; author: string; date: string }[]
  checks: { name: string; state: PullRequestCheckState }[]
  /** The methods the repository allows, in GitHub's order of preference. */
  mergeMethods: MergeMethod[]
  /** Whether the user may merge here: write access, and not one of Adamant's own branches. */
  canMerge: boolean
  /** Why merging is not offered, when it is not. */
  mergeBlockedReason: string | null
  diff: string
  truncated: boolean
}

export interface RepositoryFolder {
  workspace: Workspace
  /** Already saved, found on disk and saved now, or cloned now. */
  source: 'saved' | 'found' | 'cloned'
}

export interface RepositoryActivity {
  checks: {
    id: string
    name: string
    /**
     * Workflow file, when GitHub sent one. A run's name is often the commit message, so CI and
     * CD on the same push would otherwise be one row.
     */
    workflow: string | null
    sha: string
    branch: string | null
    status: string
    conclusion: string | null
    url: string
    updatedAt: string
  }[]
  commits: { sha: string; message: string; author: string; date: string; url: string }[]
  pullRequests: {
    number: number
    title: string
    headBranch: string
    baseBranch: string
    headSha: string
    mergeable: 'CONFLICTING' | 'MERGEABLE' | 'UNKNOWN'
    url: string
    updatedAt: string
    draft: boolean
  }[]
  errors: string[]
  checkedAt: string
}

/** Mirrors `ResolveConflictRequestSchema`: a pull request, or two branches with none between them. */
export type ResolveConflictRequest =
  | { prNumber: number }
  | {
      /** The branch the resolution lands on, through a fix pull request into it. */
      sourceBranch: string
      /** The branch merged into it. */
      targetBranch: string
    }

/** Mirrors `ConflictRefusalReasonSchema`. Show `ConflictResolution.message` rather than these. */
export type ConflictRefusalReason =
  | 'not_found'
  | 'not_open'
  | 'cross_repository'
  | 'unsupported'
  | 'no_conflict'
  | 'checking'
  | 'healing_off'
  | 'daily_limit'
  | 'unavailable'

/** Mirrors `ConflictResolutionSchema` in `@adamant/contract`. */
export interface ConflictResolution {
  id: string
  repositoryId: string
  /** `automatic` when the background sync found the conflicting pull request itself. */
  trigger: 'manual' | 'automatic'
  /** `requested` until the worker has read GitHub; then `queued` (see `run`) or `refused`. */
  status: 'requested' | 'queued' | 'refused'
  /** Null for two branches with no pull request between them. */
  prNumber: number | null
  sourceBranch: string | null
  targetBranch: string | null
  sourceSha: string | null
  targetSha: string | null
  reason: ConflictRefusalReason | null
  /** Why it was refused, written to be shown as it is; null unless refused. */
  message: string | null
  /** The conflict heal; follow it like any heal (getRun, the activity stream). */
  run: {
    id: string
    status: RunStatus
    /** The fix pull request into `sourceBranch`, once opened. */
    prNumber: number | null
    prUrl: string | null
  } | null
  requestedAt: string
  updatedAt: string
}

/** Mirrors `ConflictSettingsSchema`: whether the sync resolves conflicting pull requests itself. */
export interface ConflictSettings {
  autoResolve: boolean
}

export interface ConflictSettingsStatus extends ConflictSettings {
  canManage: boolean
}

export interface RepositorySecurityScan {
  status: 'queued' | 'running' | 'complete' | 'incomplete' | 'skipped'
  scannedSha: string | null
  finishedAt: string | null
  error: string | null
}

export interface RepositoryVulnerabilities {
  findings: DesktopSecurityFinding[]
  scan: RepositorySecurityScan | null
}

export interface DesktopSecurityFinding {
  id: string
  repositoryId: string
  packageName: string
  installedVersion: string
  advisoryId: string
  cveAliases: string[]
  severity: 'critical' | 'high' | 'moderate' | 'low'
  fixedVersion: string | null
  summary: string
  status: 'open' | 'fixing' | 'fixed' | 'ignored' | 'scanner_error' | 'reproduced'
  runId: string | null
  scannedSha: string
  firstSeenAt: string
  lastSeenAt: string
  createdAt: string
  updatedAt: string
  /** Source-code findings only: the weakness (`CWE-22`); `packageName` then holds the file. */
  cweId?: string
  reproduced?: boolean
  oracleStatus?: 'pending' | 'passed' | 'failed' | 'inconclusive' | null
}
