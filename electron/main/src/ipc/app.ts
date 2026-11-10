import { app, ipcMain } from 'electron'
import {
  IpcChannel,
  LOCAL_SETTINGS_KEYS,
  LOCAL_SETTING_MAX_LENGTH,
  type AppInfo,
} from '@adamant/shared'
import { getLocalSettingsSnapshot, setLocalSettingValue } from '../local-settings-file'
import { localSettingEntry } from '../local-settings.mjs'

export function registerAppIpc(): void {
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

  ipcMain.handle(IpcChannel.GetLocalSettings, () => getLocalSettingsSnapshot())
  // The renderer is untrusted: only known keys, only text, and a size cap per value.
  ipcMain.handle(IpcChannel.SetLocalSettings, (_event, key: unknown, value: unknown) => {
    const entry = localSettingEntry(key, value, LOCAL_SETTINGS_KEYS, LOCAL_SETTING_MAX_LENGTH)
    setLocalSettingValue(entry.key, entry.value)
  })
}
