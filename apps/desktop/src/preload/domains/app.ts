import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type ApiHealth,
  type AppIconId,
  type AppInfo,
  type DetectedProvider,
  type DetectedShell,
  type HardwareAcceleration,
  type LocalSettingsSnapshot,
  type LogTail,
  type ResourceUsage,
} from '@adamant/desktop-contract'

export const appApi: Pick<
  AdamantApi,
  | 'getAppInfo'
  | 'getLocalSettings'
  | 'setLocalSetting'
  | 'checkApiHealth'
  | 'getResourceUsage'
  | 'setPreventSleep'
  | 'onSystemWake'
  | 'getHardwareAcceleration'
  | 'setHardwareAcceleration'
  | 'getLogTail'
  | 'revealLogFile'
  | 'detectProviders'
  | 'listShells'
  | 'getAppIcon'
  | 'setAppIcon'
  | 'requestMicrophone'
  | 'transcribeVoice'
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
  onSystemWake: (callback) => {
    const listener = (_event: IpcRendererEvent) => callback()
    ipcRenderer.on(IpcChannel.SystemWake, listener)
    return () => ipcRenderer.removeListener(IpcChannel.SystemWake, listener)
  },
  getHardwareAcceleration: () =>
    ipcRenderer.invoke(IpcChannel.GetHardwareAcceleration) as Promise<HardwareAcceleration>,
  setHardwareAcceleration: (enabled) =>
    ipcRenderer.invoke(
      IpcChannel.SetHardwareAcceleration,
      enabled,
    ) as Promise<HardwareAcceleration>,
  getLogTail: () => ipcRenderer.invoke(IpcChannel.GetLogTail) as Promise<LogTail>,
  revealLogFile: () => ipcRenderer.invoke(IpcChannel.RevealLogFile) as Promise<void>,
  detectProviders: () =>
    ipcRenderer.invoke(IpcChannel.ProvidersDetect) as Promise<DetectedProvider[]>,
  listShells: () => ipcRenderer.invoke(IpcChannel.ShellsList) as Promise<DetectedShell[]>,
  getAppIcon: () => ipcRenderer.invoke(IpcChannel.AppIconGet) as Promise<AppIconId>,
  setAppIcon: (id) => ipcRenderer.invoke(IpcChannel.AppIconSet, id) as Promise<AppIconId>,
  requestMicrophone: () => ipcRenderer.invoke(IpcChannel.MicrophoneRequest) as Promise<boolean>,
  transcribeVoice: (recording) =>
    ipcRenderer.invoke(IpcChannel.VoiceTranscribe, recording) as Promise<string>,
}
