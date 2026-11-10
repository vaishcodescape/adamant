import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ApiRunDetail,
  type Repository,
  type RunSummary,
} from '@adamant/shared'

export const runsApi: Pick<AdamantApi, 'listRuns' | 'getRun' | 'createRun' | 'listRepositories'> =
  {
    listRuns: () => ipcRenderer.invoke(IpcChannel.RunsList) as Promise<RunSummary[]>,
    getRun: (id) => ipcRenderer.invoke(IpcChannel.RunsGet, id) as Promise<ApiRunDetail>,
    createRun: (request) =>
      ipcRenderer.invoke(IpcChannel.RunsCreate, {
        repositoryId: request.repositoryId,
        sourceSha: request.sourceSha,
      }) as Promise<RunSummary>,
    listRepositories: () => ipcRenderer.invoke(IpcChannel.ReposList) as Promise<Repository[]>,
  }
