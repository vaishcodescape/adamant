import { ipcRenderer } from 'electron'
import { IpcChannel, type AdamantApi, type UserSettings } from '@adamant/desktop-contract'

export const settingsApi: Pick<AdamantApi, 'getSettings' | 'setAutoMerge'> = {
  getSettings: () => ipcRenderer.invoke(IpcChannel.SettingsGet) as Promise<UserSettings>,
  setAutoMerge: (autoMerge) =>
    ipcRenderer.invoke(IpcChannel.SettingsSetAutoMerge, autoMerge) as Promise<UserSettings>,
}
