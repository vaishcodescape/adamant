import { dialog, ipcMain } from 'electron'
import { IpcChannel } from '@adamant/shared'
import { HostRequest } from '../../../../server/orchestrator/contract.ts'
import { type LocalHostClient } from '../local-host-client'
import {
  cancelPerformanceScan,
  getPerformanceScan,
  startPerformanceScan,
} from '../performance-scans'

export function registerLocalHostIpc(host: Pick<LocalHostClient, 'request'>): void {
  const call = (request: unknown) => host.request(HostRequest.parse(request))
  ipcMain.handle(IpcChannel.ChooseRepository, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Choose a repository for Adamant',
    })
    const directory = result.filePaths[0]
    if (result.canceled || !directory) return null
    return call({ method: 'register', directory })
  })
  ipcMain.handle(IpcChannel.ListLocalRepositories, () => call({ method: 'repositories' }))
  ipcMain.handle(IpcChannel.StartLocalWorkflow, (_event, input: unknown) =>
    call({ method: 'start', input }),
  )
  ipcMain.handle(IpcChannel.ListLocalWorkflows, (_event, repositoryId: unknown) =>
    call({ method: 'workflows', repositoryId }),
  )
  ipcMain.handle(IpcChannel.GetLocalWorkflow, (_event, runId: unknown, after: unknown) =>
    call({ method: 'snapshot', runId, after }),
  )
  ipcMain.handle(IpcChannel.CancelLocalWorkflow, async (_event, runId: unknown) => {
    await call({ method: 'cancel', runId })
  })
  // A folder path from the renderer is checked against the user's own list before it is used.
  ipcMain.handle(IpcChannel.PerformanceScanGet, (_event, folder: unknown) =>
    getPerformanceScan(host, folder),
  )
  ipcMain.handle(IpcChannel.PerformanceScanStart, (_event, folder: unknown) =>
    startPerformanceScan(host, folder),
  )
  ipcMain.handle(IpcChannel.PerformanceScanCancel, (_event, folder: unknown) =>
    cancelPerformanceScan(host, folder),
  )
}
