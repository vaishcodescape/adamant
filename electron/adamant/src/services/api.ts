import { type AdamantApi } from '@adamant/shared'
import { type DataSource } from '../types/auth'
import {
  type ActivityMessage,
  type RepositoryItem,
  type RunDetail,
  type RunStatus,
  type RunSummary,
  type SystemMetrics,
  type UserSettings,
} from '../types/workbench'
import { DEMO_ACTIVITY, DEMO_REPOSITORIES, demoDetail, demoRuns } from './demo'

/** A full commit SHA, the only form POST /runs accepts. */
export const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/**
 * Everything a screen can ask for. Two implementations: live, which goes
 * through main (the renderer never calls the API itself: AGENTS.md, and the
 * CSP allows only `connect-src 'self'`), and demo, which serves sample data.
 */
export interface DataClient {
  source: DataSource
  listRuns(): Promise<RunSummary[]>
  getRun(id: string): Promise<RunDetail>
  createRun(params: { repositoryId: string; sourceSha: string }): Promise<RunSummary>
  listRepositories(): Promise<RepositoryItem[]>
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

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const upper = sorted[mid] ?? 0
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? upper) + upper) / 2 : upper
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000)
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

const ACTIVE: readonly RunStatus[] = ['queued', 'running', 'publishing']
const NEEDS_YOU: readonly RunStatus[] = ['awaiting_hitl', 'changes_requested']
const FINISHED: readonly RunStatus[] = ['succeeded', 'failed', 'aborted', 'report_only']

export function isActiveStatus(status: RunStatus): boolean {
  return ACTIVE.includes(status)
}

export function needsAttention(status: RunStatus): boolean {
  return NEEDS_YOU.includes(status)
}

export function isFinished(status: RunStatus): boolean {
  return FINISHED.includes(status)
}

/** Derived from the runs on screen, so the cards never disagree with the table. */
export function computeMetrics(runs: readonly RunSummary[]): SystemMetrics {
  const finished = runs.filter((r) => ['succeeded', 'failed', 'aborted'].includes(r.status))
  const succeeded = finished.filter((r) => r.status === 'succeeded').length
  const durations = finished.map((r) => Date.parse(r.updatedAt) - Date.parse(r.createdAt))
  const medianMs = median(durations)

  return {
    totalRuns: runs.length,
    successRate:
      finished.length === 0 ? '—' : `${Math.round((succeeded / finished.length) * 100)}%`,
    activeSandboxes: runs.filter((r) => r.status === 'running').length,
    medianDuration: medianMs === null ? '—' : formatDuration(medianMs),
  }
}

/** Human words for each status, used everywhere a status is shown. */
export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  report_only: 'Report only',
  awaiting_hitl: 'Needs approval',
  changes_requested: 'Changes requested',
  publishing: 'Publishing',
  succeeded: 'Succeeded',
  aborted: 'Aborted',
  failed: 'Failed',
}
