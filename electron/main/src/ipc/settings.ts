import { ipcMain } from 'electron'
import { IpcChannel } from '@adamant/shared'
import * as api from '../api-client'

export function registerSettingsIpc(): void {
  ipcMain.handle(IpcChannel.SettingsGet, () => api.getSettings())
  ipcMain.handle(IpcChannel.SettingsSetAutoMerge, (_event, value: unknown) => {
    if (typeof value !== 'boolean') throw new Error('autoMerge must be true or false')
    return api.setAutoMerge(value)
  })
}
