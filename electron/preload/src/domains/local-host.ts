import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type LocalRepository,
  type LocalWorkflow,
  type LocalWorkflowSnapshot,
  type PerformanceScan,
} from '@adamant/shared'

export const localHostApi: Pick<
  AdamantApi,
  | 'chooseRepository'
  | 'listLocalRepositories'
  | 'startLocalWorkflow'
  | 'listLocalWorkflows'
  | 'getLocalWorkflow'
  | 'cancelLocalWorkflow'
  | 'getPerformanceScan'
  | 'startPerformanceScan'
  | 'cancelPerformanceScan'
> = {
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
  getPerformanceScan: (folderPath) =>
    ipcRenderer.invoke(IpcChannel.PerformanceScanGet, folderPath) as Promise<PerformanceScan>,
  startPerformanceScan: (folderPath) =>
    ipcRenderer.invoke(IpcChannel.PerformanceScanStart, folderPath) as Promise<PerformanceScan>,
  cancelPerformanceScan: (folderPath) =>
    ipcRenderer.invoke(IpcChannel.PerformanceScanCancel, folderPath) as Promise<PerformanceScan>,
}
