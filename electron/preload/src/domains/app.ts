import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type AppInfo,
  type LocalSettingsSnapshot,
} from '@adamant/shared'

export const appApi: Pick<AdamantApi, 'getAppInfo' | 'getLocalSettings' | 'setLocalSetting'> = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo) as Promise<AppInfo>,
  getLocalSettings: () =>
    ipcRenderer.invoke(IpcChannel.GetLocalSettings) as Promise<LocalSettingsSnapshot>,
  setLocalSetting: (key, value) =>
    ipcRenderer.invoke(IpcChannel.SetLocalSettings, key, value) as Promise<void>,
}
