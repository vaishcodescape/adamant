import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ApiRunDetail,
  type Repository,
  type RunSummary,
} from '@adamant/desktop-contract'

export const runsApi: Pick<
  AdamantApi,
  | 'listRuns'
  | 'getRun'
  | 'createRun'
  | 'stopRun'
  | 'resumeRun'
  | 'listRepositories'
  | 'listHealModels'
> = {
  listRuns: () => ipcRenderer.invoke(IpcChannel.RunsList) as Promise<RunSummary[]>,
  getRun: (id) => ipcRenderer.invoke(IpcChannel.RunsGet, id) as Promise<ApiRunDetail>,
  createRun: (request) =>
    ipcRenderer.invoke(IpcChannel.RunsCreate, {
      repositoryId: request.repositoryId,
      sourceSha: request.sourceSha,
      ...(request.modelSettings === undefined ? {} : { modelSettings: request.modelSettings }),
    }) as Promise<RunSummary>,
  stopRun: (id) => ipcRenderer.invoke(IpcChannel.RunsStop, id) as Promise<RunSummary>,
  resumeRun: (id) => ipcRenderer.invoke(IpcChannel.RunsResume, id) as Promise<RunSummary>,
  listHealModels: () => ipcRenderer.invoke(IpcChannel.HealModels),
  listRepositories: () => ipcRenderer.invoke(IpcChannel.ReposList) as Promise<Repository[]>,
}
