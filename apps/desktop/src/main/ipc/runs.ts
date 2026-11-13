import { HealModelSettingsSchema } from '../../../../../packages/contract/src/heal-settings.ts'
import { handle } from './handle'
import { IpcChannel, type CreateRunRequest, type HealModelChoice } from '@adamant/desktop-contract'
import * as api from '../api-client'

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

function createRunRequest(value: unknown): CreateRunRequest {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid run request')
  const { repositoryId, sourceSha, modelSettings } = value as Record<string, unknown>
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
  return {
    repositoryId,
    sourceSha: sourceSha.trim().toLowerCase(),
    ...(settings === null ? {} : { modelSettings: settings }),
  }
}

export function registerRunsIpc(): void {
  handle(IpcChannel.RunsList, () => api.listRuns())
  handle(IpcChannel.RunsGet, (_event, id: unknown) => api.getRun(runId(id)))
  handle(IpcChannel.RunsCreate, (_event, request: unknown) =>
    api.createRun(createRunRequest(request)),
  )
  handle(IpcChannel.RunsStop, (_event, id: unknown) => api.stopRun(runId(id)))
  handle(IpcChannel.RunsResume, (_event, id: unknown) => api.resumeRun(runId(id)))
  handle(IpcChannel.HealModels, () => api.listHealModels())
  handle(IpcChannel.ReposList, () => api.listRepositories())
}
