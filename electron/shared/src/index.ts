/**
 * The contract between the Electron main process and the renderer.
 *
 * Both sides import from here, so a channel rename or a payload change is a
 * type error rather than a runtime surprise. Nothing in this package may
 * import `electron` — it is bundled into the renderer as well.
 */

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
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

/** The surface `preload` exposes on `window.adamant`. */
export interface AdamantApi {
  getAppInfo(): Promise<AppInfo>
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
