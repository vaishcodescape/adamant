import { contextBridge, ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type AppInfo,
  type LocalRepository,
  type LocalWorkflow,
  type LocalWorkflowSnapshot,
} from '@adamant/shared'

/**
 * The only bridge between the renderer and Node. Each method is an explicit,
 * typed call — `ipcRenderer` itself is deliberately never handed across.
 */
const api: AdamantApi = {
  chooseRepository: () =>
    ipcRenderer.invoke(IpcChannel.ChooseRepository) as Promise<LocalRepository | null>,
  listLocalRepositories: () =>
    ipcRenderer.invoke(IpcChannel.ListLocalRepositories) as Promise<LocalRepository[]>,
  startLocalWorkflow: (input) =>
    ipcRenderer.invoke(IpcChannel.StartLocalWorkflow, input) as Promise<LocalWorkflow>,
  listLocalWorkflows: (repositoryId) =>
    ipcRenderer.invoke(IpcChannel.ListLocalWorkflows, repositoryId) as Promise<LocalWorkflow[]>,
  getLocalWorkflow: (runId, after) =>
    ipcRenderer.invoke(IpcChannel.GetLocalWorkflow, runId, after) as Promise<LocalWorkflowSnapshot>,
  cancelLocalWorkflow: (runId) =>
    ipcRenderer.invoke(IpcChannel.CancelLocalWorkflow, runId) as Promise<void>,
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo) as Promise<AppInfo>,
}

contextBridge.exposeInMainWorld('adamant', api)
