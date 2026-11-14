import { handle } from './handle'
import { IpcChannel } from '@adamant/desktop-contract'
import * as api from '../api-client'

export function registerSettingsIpc(): void {
  handle(IpcChannel.SettingsGet, () => api.getSettings())
  handle(IpcChannel.SettingsSetAutoMerge, (_event, value: unknown) => {
    if (typeof value !== 'boolean') throw new Error('autoMerge must be true or false')
    return api.setAutoMerge(value)
  })
}
