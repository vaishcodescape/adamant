// The renderer's data, re-expressed from PR #104's services/api.ts. It all goes through main: the
// renderer never calls the API itself (AGENTS.md), and the CSP allows only `connect-src 'self'`.
import {
  type CreateRunRequest,
  type ActivityMessage,
  type AdamantApi,
  type EscalateRunRequest,
  type HitlDecisionRequest,
  type HitlDecisionResult,
  type Repository,
  type RunControlRequest,
  type RunListPage,
  type RunListQuery,
  type RunSummary,
  type UserSettings,
} from '@adamant/desktop-contract'
import { type RunDetail } from '@/types/workbench'

export interface DataClient {
  listRuns(): Promise<RunSummary[]>
  listRunsPage(query?: RunListQuery): Promise<RunListPage>
  getRun(id: string): Promise<RunDetail>
  createRun(params: CreateRunRequest): Promise<RunSummary>
  /** Stops a queued or running heal; one that already finished comes back unchanged. */
  stopRun(id: string, options?: RunControlRequest): Promise<RunSummary>
  /** Puts a stopped or failed heal back to carry on from where it was. */
  resumeRun(id: string, options?: RunControlRequest): Promise<RunSummary>
  /** Escalates an active or waiting run to `awaiting_hitl` with a maintainer reason. */
  escalateRun(id: string, request: EscalateRunRequest): Promise<RunSummary>
  /** Records an authorized HITL decision (`approve`, `request_changes`, `abort`). */
  hitlDecision(id: string, request: HitlDecisionRequest): Promise<HitlDecisionResult>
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
    listRuns: () => unwrap(bridge.listRuns()),
    listRunsPage: (query) => unwrap(bridge.listRunsPage(query)),
    getRun: (id) => unwrap(bridge.getRun(id)),
    createRun: (params) => unwrap(bridge.createRun(params)),
    stopRun: (id, options) => unwrap(bridge.stopRun(id, options)),
    resumeRun: (id, options) => unwrap(bridge.resumeRun(id, options)),
    escalateRun: (id, request) => unwrap(bridge.escalateRun(id, request)),
    hitlDecision: (id, request) => unwrap(bridge.hitlDecision(id, request)),
    listRepositories: () => unwrap(bridge.listRepositories()),
    getSettings: () => unwrap(bridge.getSettings()),
    setAutoMerge: (value) => unwrap(bridge.setAutoMerge(value)),
    subscribeActivity: (callback) =>
      bridge.subscribeActivity((message) => callback(message, new Date().toISOString())),
  }
}
