import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type ActivityMessage,
  type AdamantApi,
  type ApiRunDetail,
  type AppInfo,
  type AuthStatus,
  type Repository,
  type RunSummary,
  type UserSettings,
} from '@adamant/shared'

/**
 * The only bridge between the renderer and Node. Each method is an explicit,
 * typed call — `ipcRenderer` itself is deliberately never handed across, and
 * listeners receive the payload, never the IPC event.
 */
const api: AdamantApi = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo) as Promise<AppInfo>,

  getAuthStatus: () => ipcRenderer.invoke(IpcChannel.AuthStatus) as Promise<AuthStatus>,
  startGithubSignIn: () => ipcRenderer.invoke(IpcChannel.AuthStartGithub) as Promise<AuthStatus>,
  cancelSignIn: () => ipcRenderer.invoke(IpcChannel.AuthCancel) as Promise<AuthStatus>,
  signOut: () => ipcRenderer.invoke(IpcChannel.AuthSignOut) as Promise<AuthStatus>,
  onAuthChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, status: AuthStatus) => callback(status)
    ipcRenderer.on(IpcChannel.AuthChanged, listener)
    return () => ipcRenderer.removeListener(IpcChannel.AuthChanged, listener)
  },

  listRuns: () => ipcRenderer.invoke(IpcChannel.RunsList) as Promise<RunSummary[]>,
  getRun: (id) => ipcRenderer.invoke(IpcChannel.RunsGet, id) as Promise<ApiRunDetail>,
  createRun: (request) =>
    ipcRenderer.invoke(IpcChannel.RunsCreate, {
      repositoryId: request.repositoryId,
      sourceSha: request.sourceSha,
    }) as Promise<RunSummary>,
  listRepositories: () => ipcRenderer.invoke(IpcChannel.ReposList) as Promise<Repository[]>,

  getSettings: () => ipcRenderer.invoke(IpcChannel.SettingsGet) as Promise<UserSettings>,
  setAutoMerge: (autoMerge) =>
    ipcRenderer.invoke(IpcChannel.SettingsSetAutoMerge, autoMerge) as Promise<UserSettings>,

  subscribeActivity: (callback) => {
    const listener = (_event: IpcRendererEvent, message: ActivityMessage) => callback(message)
    ipcRenderer.on(IpcChannel.ActivityEvent, listener)
    ipcRenderer.send(IpcChannel.ActivitySubscribe)
    return () => {
      ipcRenderer.removeListener(IpcChannel.ActivityEvent, listener)
      ipcRenderer.send(IpcChannel.ActivityUnsubscribe)
    }
  },
}

contextBridge.exposeInMainWorld('adamant', api)
