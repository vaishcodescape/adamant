// The renderer's two data sources, re-expressed from PR #104's services/api.ts: live, which goes
// through main (the renderer never calls the API itself: AGENTS.md, and the CSP allows only
// `connect-src 'self'`), and demo, which serves sample data.
import {
  type CreateRunRequest,
  type ActivityMessage,
  type AdamantApi,
  type Repository,
  type RunSummary,
  type UserSettings,
} from '@adamant/shared'
import { DEMO_ACTIVITY, DEMO_REPOSITORIES, demoDetail, demoRuns } from '@/services/demo'
import { type RunDetail } from '@/types/workbench'

export type DataSource = 'live' | 'demo'

/** A full commit SHA, the only form POST /runs accepts. */
export const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

export interface DataClient {
  readonly source: DataSource
  listRuns(): Promise<RunSummary[]>
  getRun(id: string): Promise<RunDetail>
  createRun(params: CreateRunRequest): Promise<RunSummary>
  /** Stops a queued or running heal; one that already finished comes back unchanged. */
  stopRun(id: string): Promise<RunSummary>
  listRepositories(): Promise<Repository[]>
  getSettings(): Promise<UserSettings>
  setAutoMerge(autoMerge: boolean): Promise<UserSettings>
  /** Calls back for each activity event; returns a function that stops it. */
  subscribeActivity(callback: (message: ActivityMessage, at: string) => void): () => void
}

/** `window.adamant` with the methods this build expects, or null outside Electron. */
export function desktopBridge(): AdamantApi | null {
  const bridge = (window as { adamant?: Partial<AdamantApi> }).adamant
  return typeof bridge?.getAuthStatus === 'function' ? (bridge as AdamantApi) : null
}

/** Electron puts "Error invoking remote method 'x': Error: " before every message. */
export function bridgeMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : ''
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback
}

function unwrap<T>(promise: Promise<T>): Promise<T> {
  return promise.catch((err: unknown) => {
    throw new Error(bridgeMessage(err, 'The request failed.'))
  })
}

export function createLiveClient(bridge: AdamantApi): DataClient {
  return {
    source: 'live',
    listRuns: () => unwrap(bridge.listRuns()),
    getRun: (id) => unwrap(bridge.getRun(id)),
    createRun: (params) => unwrap(bridge.createRun(params)),
    stopRun: (id) => unwrap(bridge.stopRun(id)),
    listRepositories: () => unwrap(bridge.listRepositories()),
    getSettings: () => unwrap(bridge.getSettings()),
    setAutoMerge: (value) => unwrap(bridge.setAutoMerge(value)),
    subscribeActivity: (callback) =>
      bridge.subscribeActivity((message) => callback(message, new Date().toISOString())),
  }
}

let demoAutoMerge = false

export function createDemoClient(): DataClient {
  return {
    source: 'demo',
    listRuns: async () => [...demoRuns],
    getRun: async (id) => demoDetail(id),
    createRun: async ({ repositoryId, sourceSha }) => {
      const sha = sourceSha.trim().toLowerCase()
      if (!COMMIT_SHA.test(sha)) throw new Error('sourceSha must be a full 40-character commit SHA')
      if (!DEMO_REPOSITORIES.some((r) => r.id === repositoryId)) {
        throw new Error('That repository is not connected')
      }
      const id = `run-${crypto.randomUUID().slice(0, 8)}`
      const at = new Date().toISOString()
      const created: RunSummary = {
        id,
        repositoryId,
        sourceSha: sha,
        targetBranch: `adamant/${id}`,
        status: 'queued',
        version: 1,
        createdAt: at,
        updatedAt: at,
      }
      demoRuns.unshift(created)
      return created
    },
    stopRun: async (id) => {
      const index = demoRuns.findIndex((run) => run.id === id)
      const run = demoRuns[index]
      if (run === undefined) throw new Error('Run not found')
      if (run.status !== 'queued' && run.status !== 'running') return run
      const stopped: RunSummary = {
        ...run,
        status: 'aborted',
        version: run.version + 1,
        updatedAt: new Date().toISOString(),
      }
      demoRuns[index] = stopped
      return stopped
    },
    listRepositories: async () => [...DEMO_REPOSITORIES],
    getSettings: async () => ({ autoMerge: demoAutoMerge }),
    setAutoMerge: async (value) => {
      demoAutoMerge = value
      return { autoMerge: value }
    },
    subscribeActivity: (callback) => {
      for (const ev of [...DEMO_ACTIVITY].reverse()) {
        callback(
          { id: ev.id, type: ev.type, data: ev.data },
          new Date(Date.now() - ev.minutesAgo * 60_000).toISOString(),
        )
      }
      return () => undefined
    },
  }
}
