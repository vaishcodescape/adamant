import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type AppInfo,
  type AuthLoginProgress,
  type AuthUser,
  type GithubInstallPollArgs,
  type GithubInstallProgress,
  type GithubRepository,
  type OnboardingStatus,
} from '@adamant/shared'

/**
 * The only bridge between the renderer and Node. Each method is an explicit,
 * typed call — `ipcRenderer` itself is deliberately never handed across.
 */
const api: AdamantApi = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo) as Promise<AppInfo>,

  // Start the GitHub CLI device-flow. Main pushes progress via login-progress;
  // the renderer subscribes with onLoginProgress before calling this.
  login: () => ipcRenderer.invoke(IpcChannel.AuthLogin) as Promise<AuthUser>,

  // Subscribe to user-code pushes from main while a login is in flight.
  onLoginProgress: (callback: (progress: AuthLoginProgress) => void) => {
    const listener = (_event: IpcRendererEvent, progress: AuthLoginProgress) => {
      // Never expose the raw IpcRendererEvent to the callback.
      callback(progress)
    }
    ipcRenderer.on(IpcChannel.AuthLoginProgress, listener)
    return () => ipcRenderer.removeListener(IpcChannel.AuthLoginProgress, listener)
  },

  // Cancel an in-flight login.
  cancelLogin: () => ipcRenderer.invoke(IpcChannel.AuthLoginCancel) as Promise<void>,

  logout: () => ipcRenderer.invoke(IpcChannel.AuthLogout) as Promise<void>,

  getUser: () => ipcRenderer.invoke(IpcChannel.AuthGetUser) as Promise<AuthUser | null>,

  // ---------------------------------------------------------------------------
  // GitHub App installation
  // ---------------------------------------------------------------------------

  getInstallUrl: () =>
    ipcRenderer.invoke(IpcChannel.GithubGetInstallUrl) as Promise<{ url: string }>,

  listRepositories: () =>
    ipcRenderer.invoke(IpcChannel.GithubListRepositories) as Promise<{
      repositories: GithubRepository[]
    }>,

  startInstallPoll: (args: GithubInstallPollArgs) =>
    ipcRenderer.invoke(IpcChannel.GithubStartInstallPoll, args) as Promise<void>,

  cancelInstallPoll: () => ipcRenderer.invoke(IpcChannel.GithubCancelInstallPoll) as Promise<void>,

  dismissOnboarding: () => ipcRenderer.invoke(IpcChannel.GithubDismissOnboarding) as Promise<void>,

  checkOnboarding: () =>
    ipcRenderer.invoke(IpcChannel.GithubCheckOnboarding) as Promise<OnboardingStatus>,

  onInstallProgress: (callback: (progress: GithubInstallProgress) => void) => {
    const listener = (_event: IpcRendererEvent, progress: GithubInstallProgress) => {
      callback(progress)
    }
    ipcRenderer.on(IpcChannel.GithubInstallProgress, listener)
    return () => ipcRenderer.removeListener(IpcChannel.GithubInstallProgress, listener)
  },
}

contextBridge.exposeInMainWorld('adamant', api)
