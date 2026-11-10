import { app, dialog, ipcMain } from 'electron'
import { IpcChannel, type AppInfo } from '@adamant/shared'

import { HostRequest } from '../../../server/orchestrator/contract.ts'
import { type LocalHostClient } from './local-host-client'

export function registerIpcHandlers(host: Pick<LocalHostClient, 'request'>): void {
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
  ipcMain.handle(IpcChannel.GetAppInfo, (): AppInfo => {
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        v8: process.versions.v8,
      },
    }
  })
}
