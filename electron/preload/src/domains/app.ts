import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ApiHealth,
  type AppIconId,
  type AppInfo,
  type DetectedProvider,
  type DetectedShell,
  type LocalSettingsSnapshot,
  type LogTail,
  type ResourceUsage,
} from '@adamant/shared'

export const appApi: Pick<
  AdamantApi,
  | 'getAppInfo'
  | 'getLocalSettings'
  | 'setLocalSetting'
  | 'checkApiHealth'
  | 'getResourceUsage'
  | 'setPreventSleep'
  | 'getLogTail'
  | 'revealLogFile'
  | 'detectProviders'
  | 'listShells'
  | 'getAppIcon'
  | 'setAppIcon'
> = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo) as Promise<AppInfo>,
  getLocalSettings: () =>
    ipcRenderer.invoke(IpcChannel.GetLocalSettings) as Promise<LocalSettingsSnapshot>,
  setLocalSetting: (key, value) =>
    ipcRenderer.invoke(IpcChannel.SetLocalSettings, key, value) as Promise<void>,
  checkApiHealth: () => ipcRenderer.invoke(IpcChannel.CheckApiHealth) as Promise<ApiHealth>,
  getResourceUsage: () => ipcRenderer.invoke(IpcChannel.GetResourceUsage) as Promise<ResourceUsage>,
  setPreventSleep: (enabled) =>
    ipcRenderer.invoke(IpcChannel.SetPreventSleep, enabled) as Promise<void>,
  getLogTail: () => ipcRenderer.invoke(IpcChannel.GetLogTail) as Promise<LogTail>,
  revealLogFile: () => ipcRenderer.invoke(IpcChannel.RevealLogFile) as Promise<void>,
  detectProviders: () =>
    ipcRenderer.invoke(IpcChannel.ProvidersDetect) as Promise<DetectedProvider[]>,
  listShells: () => ipcRenderer.invoke(IpcChannel.ShellsList) as Promise<DetectedShell[]>,
  getAppIcon: () => ipcRenderer.invoke(IpcChannel.AppIconGet) as Promise<AppIconId>,
  setAppIcon: (id) => ipcRenderer.invoke(IpcChannel.AppIconSet, id) as Promise<AppIconId>,
}
