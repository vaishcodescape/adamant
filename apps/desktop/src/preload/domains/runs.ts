import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ApiRunDetail,
  type EscalateRunRequest,
  type HitlDecisionRequest,
  type HitlDecisionResult,
  type Repository,
  type RunControlRequest,
  type RunListPage,
  type RunListQuery,
  type RunSummary,
} from '@adamant/desktop-contract'

export const runsApi: Pick<
  AdamantApi,
  | 'listRuns'
  | 'listRunsPage'
  | 'getRun'
  | 'createRun'
  | 'stopRun'
  | 'resumeRun'
  | 'escalateRun'
  | 'hitlDecision'
  | 'listRepositories'
  | 'listHealModels'
> = {
  listRuns: () => ipcRenderer.invoke(IpcChannel.RunsList) as Promise<RunSummary[]>,
  listRunsPage: (query?: RunListQuery) =>
    ipcRenderer.invoke(IpcChannel.RunsListPage, query) as Promise<RunListPage>,
  getRun: (id) => ipcRenderer.invoke(IpcChannel.RunsGet, id) as Promise<ApiRunDetail>,
  createRun: (request) =>
    ipcRenderer.invoke(IpcChannel.RunsCreate, {
      repositoryId: request.repositoryId,
      sourceSha: request.sourceSha,
      ...(request.modelSettings === undefined ? {} : { modelSettings: request.modelSettings }),
    }) as Promise<RunSummary>,
  stopRun: (id, options?: RunControlRequest) =>
    ipcRenderer.invoke(IpcChannel.RunsStop, id, options) as Promise<RunSummary>,
  resumeRun: (id, options?: RunControlRequest) =>
    ipcRenderer.invoke(IpcChannel.RunsResume, id, options) as Promise<RunSummary>,
  escalateRun: (id, request: EscalateRunRequest) =>
    ipcRenderer.invoke(IpcChannel.RunsEscalate, id, request) as Promise<RunSummary>,
  hitlDecision: (id, request: HitlDecisionRequest) =>
    ipcRenderer.invoke(IpcChannel.RunsHitl, id, request) as Promise<HitlDecisionResult>,
  listHealModels: () => ipcRenderer.invoke(IpcChannel.HealModels),
  listRepositories: () => ipcRenderer.invoke(IpcChannel.ReposList) as Promise<Repository[]>,
}
