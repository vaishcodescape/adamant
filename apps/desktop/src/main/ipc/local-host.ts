import { dialog } from 'electron'
import { handle } from './handle'
import { IpcChannel } from '@adamant/desktop-contract'
import { HostRequest } from '../../../../../server/orchestrator/contract.ts'
import { type LocalHostClient } from '../local-host-client'
import {
  cancelAgentPrompt,
  cancelAgentTasks,
  getAgentPrompt,
  getAgentTasks,
  startAgentPrompt,
  startAgentTasks,
} from '../agent-prompts'
import {
  cancelPerformanceScan,
  getPerformanceScan,
  startPerformanceScan,
} from '../performance-scans'

export function registerLocalHostIpc(host: Pick<LocalHostClient, 'request'>): void {
  const call = (request: unknown) => host.request(HostRequest.parse(request))
  handle(IpcChannel.ChooseRepository, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Choose a repository for Adamant',
    })
    const directory = result.filePaths[0]
    if (result.canceled || !directory) return null
    return call({ method: 'register', directory })
  })
  handle(IpcChannel.ListLocalRepositories, () => call({ method: 'repositories' }))
  handle(IpcChannel.StartLocalWorkflow, (_event, input: unknown) =>
    call({ method: 'start', input }),
  )
  handle(IpcChannel.ListLocalWorkflows, (_event, repositoryId: unknown) =>
    call({ method: 'workflows', repositoryId }),
  )
  handle(IpcChannel.GetLocalWorkflow, (_event, runId: unknown, after: unknown) =>
    call({ method: 'snapshot', runId, after }),
  )
  handle(IpcChannel.CancelLocalWorkflow, async (_event, runId: unknown) => {
    await call({ method: 'cancel', runId })
  })
  // A folder path from the renderer is checked against the user's own list before it is used.
  handle(IpcChannel.PerformanceScanGet, (_event, folder: unknown) =>
    getPerformanceScan(host, folder),
  )
  handle(IpcChannel.PerformanceScanStart, (_event, folder: unknown) =>
    startPerformanceScan(host, folder),
  )
  handle(IpcChannel.PerformanceScanCancel, (_event, folder: unknown) =>
    cancelPerformanceScan(host, folder),
  )
  handle(IpcChannel.AgentPromptGet, (_event, folder: unknown, messageId: unknown) =>
    getAgentPrompt(host, folder, messageId),
  )
  handle(IpcChannel.AgentPromptStart, (_event, request: unknown) => startAgentPrompt(host, request))
  handle(IpcChannel.AgentPromptCancel, (_event, folder: unknown) => cancelAgentPrompt(host, folder))
  handle(IpcChannel.AgentTasksStart, (_event, request: unknown) => startAgentTasks(host, request))
  handle(IpcChannel.AgentTasksGet, (_event, folder: unknown, messageId: unknown) =>
    getAgentTasks(host, folder, messageId),
  )
  handle(IpcChannel.AgentTasksCancel, (_event, folder: unknown, messageId: unknown) =>
    cancelAgentTasks(host, folder, messageId),
  )
}
