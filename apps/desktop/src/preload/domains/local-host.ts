import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type AgentApprovalRequest,
  type AgentAttachment,
  type AgentAttachmentBatch,
  type AgentPromptTurn,
  type AgentTaskRun,
  type LocalRepository,
  type LocalWorkflow,
  type LocalWorkflowSnapshot,
  type PerformanceScan,
} from '@adamant/desktop-contract'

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
  | 'getAgentPrompt'
  | 'startAgentPrompt'
  | 'cancelAgentPrompt'
  | 'onAgentApproval'
  | 'respondAgentApproval'
  | 'startAgentTasks'
  | 'getAgentTasks'
  | 'cancelAgentTasks'
  | 'pickAgentAttachments'
  | 'addAgentAttachment'
  | 'removeAgentAttachment'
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
  getAgentPrompt: (folderPath, messageId) =>
    ipcRenderer.invoke(
      IpcChannel.AgentPromptGet,
      folderPath,
      messageId,
    ) as Promise<AgentPromptTurn>,
  startAgentPrompt: (request) =>
    ipcRenderer.invoke(IpcChannel.AgentPromptStart, request) as Promise<AgentPromptTurn>,
  cancelAgentPrompt: (folderPath, messageId) =>
    ipcRenderer.invoke(
      IpcChannel.AgentPromptCancel,
      folderPath,
      messageId,
    ) as Promise<AgentPromptTurn>,
  onAgentApproval: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: AgentApprovalRequest): void => {
      callback(request)
    }
    ipcRenderer.on(IpcChannel.AgentApprovalRequest, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.AgentApprovalRequest, listener)
    }
  },
  respondAgentApproval: (response) =>
    ipcRenderer.invoke(IpcChannel.AgentApprovalRespond, response) as Promise<void>,
  startAgentTasks: (request) =>
    ipcRenderer.invoke(IpcChannel.AgentTasksStart, {
      folderPath: request.folderPath,
      messageId: request.messageId,
      provider: request.provider,
      model: request.model,
      effort: request.effort,
      skip: request.skip,
      review: request.review,
      access: request.access,
    }) as Promise<AgentTaskRun>,
  getAgentTasks: (folderPath, messageId) =>
    ipcRenderer.invoke(IpcChannel.AgentTasksGet, folderPath, messageId) as Promise<AgentTaskRun>,
  cancelAgentTasks: (folderPath, messageId) =>
    ipcRenderer.invoke(IpcChannel.AgentTasksCancel, folderPath, messageId) as Promise<AgentTaskRun>,
  pickAgentAttachments: (room) =>
    ipcRenderer.invoke(IpcChannel.AgentAttachmentsPick, room) as Promise<AgentAttachmentBatch>,
  addAgentAttachment: (name, bytes) =>
    ipcRenderer.invoke(IpcChannel.AgentAttachmentAdd, name, bytes) as Promise<AgentAttachment>,
  removeAgentAttachment: (id) =>
    ipcRenderer.invoke(IpcChannel.AgentAttachmentRemove, id) as Promise<void>,
}
