import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { HealModelSettingsSchema } from '../../../../../packages/contract/src/heal-settings.ts'
import { handle } from './handle'
import {
  IpcChannel,
  type CreateRunRequest,
  type EscalateRunRequest,
  type HealModelChoice,
  type HitlDecisionAction,
  type HitlDecisionRequest,
  type RunControlRequest,
  type RunListQuery,
  type RunStatus,
} from '@adamant/desktop-contract'
import * as api from '../api-client'
import { localHealActivityMessage } from '../heal-activity.mts'
import { localFailedChecks, localFailure } from '../local-heal'
import { LocalHealRunner } from '../../../../../server/agent/local-runner.ts'
import { registeredWorkspacePaths } from '../workspaces'

// The renderer is untrusted: every argument is checked here, at runtime.
function runId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new Error('Invalid run id')
  }
  return value
}

/** Zod's optional fields include `undefined`; the IPC type does not, so only sent fields are set. */
function choiceOf(choice: {
  provider: HealModelChoice['provider']
  model?: string | undefined
  effort?: HealModelChoice['effort'] | undefined
}): HealModelChoice {
  return {
    provider: choice.provider,
    ...(choice.model === undefined ? {} : { model: choice.model }),
    ...(choice.effort === undefined ? {} : { effort: choice.effort }),
  }
}

/**
 * The renderer is untrusted, so a local heal runs only in a repository the user registered
 * through the native picker. It never falls back to another repository or an arbitrary path.
 */
function resolveWorkspacePath(repoPath?: string): string {
  const registered = registeredWorkspacePaths()
  if (repoPath && registered.includes(repoPath)) return repoPath
  throw new Error('Choose a repository you have added to Adamant to heal locally')
}

function createRunRequest(value: unknown): CreateRunRequest {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid run request')
  const { repositoryId, sourceSha, modelSettings, execution, repoPath } = value as Record<
    string,
    unknown
  >
  if (typeof repositoryId !== 'string' || repositoryId.length === 0 || repositoryId.length > 200) {
    throw new Error('Choose a repository')
  }
  if (typeof sourceSha !== 'string') throw new Error('Enter a commit SHA')
  const chosen = modelSettings === undefined ? null : HealModelSettingsSchema.parse(modelSettings)
  // Zod's optional fields include `undefined`. The IPC type does not, so only set a field
  // that was actually sent.
  const settings =
    chosen === null
      ? null
      : {
          ...(chosen.provider === undefined ? {} : { provider: chosen.provider }),
          ...(chosen.model === undefined ? {} : { model: chosen.model }),
          ...(chosen.effort === undefined ? {} : { effort: chosen.effort }),
          ...(chosen.fallbacks === undefined ? {} : { fallbacks: chosen.fallbacks.map(choiceOf) }),
          ...(chosen.onLimit === undefined ? {} : { onLimit: chosen.onLimit }),
        }
  const execTarget = execution === 'local' ? 'local' : execution === 'worker' ? 'worker' : undefined
  const pathVal =
    typeof repoPath === 'string' && repoPath.trim().length > 0 ? repoPath.trim() : undefined
  return {
    repositoryId,
    sourceSha: sourceSha.trim().toLowerCase(),
    ...(settings === null ? {} : { modelSettings: settings }),
    ...(execTarget !== undefined ? { execution: execTarget } : {}),
    ...(pathVal !== undefined ? { repoPath: pathVal } : {}),
  }
}

const activeLocalRuns = new Map<string, AbortController>()

const VALID_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'report_only',
  'awaiting_hitl',
  'changes_requested',
  'publishing',
  'succeeded',
  'aborted',
  'failed',
]

const VALID_HITL_ACTIONS: readonly HitlDecisionAction[] = ['approve', 'request_changes', 'abort']

function optionalExpectedVersion(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('Invalid expectedVersion')
  }
  return value
}

function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > 2000) {
    throw new Error('Invalid reason')
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseControlRequest(value: unknown): RunControlRequest | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid run control options')
  }
  const rec = value as Record<string, unknown>
  const expectedVersion = optionalExpectedVersion(rec.expectedVersion)
  const reason = optionalReason(rec.reason)
  return {
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    ...(reason !== undefined ? { reason } : {}),
  }
}

function parseEscalateRequest(value: unknown): EscalateRunRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid escalation request')
  }
  const rec = value as Record<string, unknown>
  const reason = optionalReason(rec.reason)
  if (!reason) throw new Error('Escalation reason is required')
  const expectedVersion = optionalExpectedVersion(rec.expectedVersion)
  return {
    reason,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  }
}

function parseHitlRequest(value: unknown): HitlDecisionRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid HITL decision request')
  }
  const rec = value as Record<string, unknown>
  if (!VALID_HITL_ACTIONS.includes(rec.action as HitlDecisionAction)) {
    throw new Error('Invalid HITL decision action')
  }
  const reason = optionalReason(rec.reason)
  const expectedVersion = optionalExpectedVersion(rec.expectedVersion)
  return {
    action: rec.action as HitlDecisionAction,
    ...(reason !== undefined ? { reason } : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  }
}

function parseRunListQuery(value: unknown): RunListQuery | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid run filter query')
  }
  const rec = value as Record<string, unknown>
  let status: RunStatus[] | undefined
  if (rec.status !== undefined) {
    if (!Array.isArray(rec.status)) throw new Error('Invalid status filter')
    status = rec.status.map((item) => {
      if (!VALID_STATUSES.includes(item as RunStatus)) throw new Error('Invalid status filter')
      return item as RunStatus
    })
  }
  const repositoryId =
    typeof rec.repositoryId === 'string' && rec.repositoryId.trim().length > 0
      ? rec.repositoryId.trim().slice(0, 128)
      : undefined
  const q =
    typeof rec.q === 'string' && rec.q.trim().length > 0 ? rec.q.trim().slice(0, 100) : undefined
  const from = typeof rec.from === 'string' && rec.from.length <= 64 ? rec.from : undefined
  const to = typeof rec.to === 'string' && rec.to.length <= 64 ? rec.to : undefined
  let limit: number | undefined
  if (rec.limit !== undefined) {
    if (
      typeof rec.limit !== 'number' ||
      !Number.isInteger(rec.limit) ||
      rec.limit < 1 ||
      rec.limit > 100
    ) {
      throw new Error('Invalid limit')
    }
    limit = rec.limit
  }
  let offset: number | undefined
  if (rec.offset !== undefined) {
    if (
      typeof rec.offset !== 'number' ||
      !Number.isInteger(rec.offset) ||
      rec.offset < 0 ||
      rec.offset > 10_000
    ) {
      throw new Error('Invalid offset')
    }
    offset = rec.offset
  }
  return {
    ...(status && status.length > 0 ? { status } : {}),
    ...(repositoryId ? { repositoryId } : {}),
    ...(q ? { q } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  }
}

function abortActiveLocalRun(rId: string): void {
  const localController = activeLocalRuns.get(rId)
  if (localController) {
    localController.abort()
    activeLocalRuns.delete(rId)
  }
}

export function registerRunsIpc(): void {
  handle(IpcChannel.RunsList, () => api.listRuns())
  handle(IpcChannel.RunsListPage, (_event, query: unknown) =>
    api.listRunsPage(parseRunListQuery(query)),
  )
  handle(IpcChannel.RunsGet, (_event, id: unknown) => api.getRun(runId(id)))
  handle(IpcChannel.RunsCreate, async (_event, request: unknown) => {
    const input = createRunRequest(request)
    // Checked before the server records a run that nothing would then heal.
    const targetPath = input.execution === 'local' ? resolveWorkspacePath(input.repoPath) : ''
    const [run, failure] = await Promise.all([
      api.createRun(input),
      input.execution === 'local'
        ? localFailure(targetPath, input.sourceSha).catch(() => ({ logs: '', steps: [] }))
        : Promise.resolve({ logs: '', steps: [] }),
    ])

    if (input.execution === 'local') {
      const controller = new AbortController()
      activeLocalRuns.set(run.id, controller)

      const runner = new LocalHealRunner({
        publishCandidate: (rId, pub) => api.publishLocalRun(rId, pub),
        syncEvents: (rId, events) => api.ingestRunEvents(rId, events),
        onProgress: (event) => {
          const message = localHealActivityMessage(run.id, event)
          for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send(IpcChannel.ActivityEvent, message)
          }
        },
      })

      void runner
        .run({
          runId: run.id,
          repositoryId: input.repositoryId,
          repoPath: targetPath,
          sourceSha: input.sourceSha,
          modelSettings: input.modelSettings,
          signal: controller.signal,
          ...(failure.logs.length > 0 ? { failureLogs: failure.logs } : {}),
          failedChecks: () => localFailedChecks(targetPath, input.sourceSha, failure.steps),
          setRunKind: () => api.setLocalRunKind(run.id).catch(() => undefined),
          cacheDir: join(tmpdir(), 'adamant-sandbox-cache', run.repositoryId),
        })
        .then(async (result) => {
          // Nothing else would end a run the runner gave up on: it would stay queued on the server.
          if (result.status === 'failed' && !controller.signal.aborted) await api.stopRun(run.id)
        })
        .catch((error: unknown) => {
          console.error(`[local-runner] run ${run.id} failed:`, error)
        })
        .finally(() => {
          activeLocalRuns.delete(run.id)
        })
    }

    return run
  })
  handle(IpcChannel.RunsStop, async (_event, id: unknown, options: unknown) => {
    const rId = runId(id)
    abortActiveLocalRun(rId)
    return api.stopRun(rId, parseControlRequest(options))
  })
  handle(IpcChannel.RunsResume, (_event, id: unknown, options: unknown) =>
    api.resumeRun(runId(id), parseControlRequest(options)),
  )
  handle(IpcChannel.RunsEscalate, async (_event, id: unknown, request: unknown) => {
    const rId = runId(id)
    // Abort only once the server has accepted: a refused escalation (stale version, 403) must
    // not leave a run the server still calls running with no local runner behind it.
    const result = await api.escalateRun(rId, parseEscalateRequest(request))
    abortActiveLocalRun(rId)
    return result
  })
  handle(IpcChannel.RunsHitl, (_event, id: unknown, request: unknown) =>
    api.hitlDecision(runId(id), parseHitlRequest(request)),
  )
  handle(IpcChannel.HealModels, () => api.listHealModels())
  handle(IpcChannel.ReposList, () => api.listRepositories())
}
