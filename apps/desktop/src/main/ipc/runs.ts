import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { HealModelSettingsSchema } from '../../../../../packages/contract/src/heal-settings.ts'
import { handle } from './handle'
import { IpcChannel, type CreateRunRequest, type HealModelChoice } from '@adamant/desktop-contract'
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

export function registerRunsIpc(): void {
  handle(IpcChannel.RunsList, () => api.listRuns())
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
  handle(IpcChannel.RunsStop, async (_event, id: unknown) => {
    const rId = runId(id)
    const localController = activeLocalRuns.get(rId)
    if (localController) {
      localController.abort()
      activeLocalRuns.delete(rId)
    }
    return api.stopRun(rId)
  })
  handle(IpcChannel.RunsResume, (_event, id: unknown) => api.resumeRun(runId(id)))
  handle(IpcChannel.HealModels, () => api.listHealModels())
  handle(IpcChannel.ReposList, () => api.listRepositories())
}
