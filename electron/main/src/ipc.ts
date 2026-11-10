import { app, ipcMain, type WebContents } from 'electron'
import { IpcChannel, type AppInfo, type CreateRunRequest } from '@adamant/shared'
import * as api from './api-client'

// The renderer is untrusted: every argument is checked here, at runtime.
function runId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new Error('Invalid run id')
  }
  return value
}

function createRunRequest(value: unknown): CreateRunRequest {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid run request')
  const { repositoryId, sourceSha } = value as Record<string, unknown>
  if (typeof repositoryId !== 'string' || repositoryId.length === 0 || repositoryId.length > 200) {
    throw new Error('Choose a repository')
  }
  if (typeof sourceSha !== 'string') throw new Error('Enter a commit SHA')
  return { repositoryId, sourceSha: sourceSha.trim().toLowerCase() }
}

const activityRelays = new Map<number, () => void>()

function stopActivity(contents: WebContents) {
  activityRelays.get(contents.id)?.()
  activityRelays.delete(contents.id)
}

export function registerIpcHandlers(): void {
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

  ipcMain.handle(IpcChannel.AuthStatus, () => api.getAuthStatus())
  ipcMain.handle(IpcChannel.AuthStartGithub, () => api.startGithubSignIn())
  ipcMain.handle(IpcChannel.AuthCancel, () => api.cancelSignIn())
  ipcMain.handle(IpcChannel.AuthSignOut, () => api.signOut())

  ipcMain.handle(IpcChannel.RunsList, () => api.listRuns())
  ipcMain.handle(IpcChannel.RunsGet, (_event, id: unknown) => api.getRun(runId(id)))
  ipcMain.handle(IpcChannel.RunsCreate, (_event, request: unknown) =>
    api.createRun(createRunRequest(request)),
  )
  ipcMain.handle(IpcChannel.ReposList, () => api.listRepositories())

  ipcMain.handle(IpcChannel.SettingsGet, () => api.getSettings())
  ipcMain.handle(IpcChannel.SettingsSetAutoMerge, (_event, value: unknown) => {
    if (typeof value !== 'boolean') throw new Error('autoMerge must be true or false')
    return api.setAutoMerge(value)
  })

  // One relay per window; a reload or a second subscribe replaces the first.
  ipcMain.on(IpcChannel.ActivitySubscribe, (event) => {
    const contents = event.sender
    stopActivity(contents)
    const stop = api.relayActivity(
      (message) => contents.send(IpcChannel.ActivityEvent, message),
      () => !contents.isDestroyed(),
    )
    activityRelays.set(contents.id, stop)
    contents.once('destroyed', () => stopActivity(contents))
  })
  ipcMain.on(IpcChannel.ActivityUnsubscribe, (event) => stopActivity(event.sender))
}
