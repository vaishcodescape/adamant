import { ipcMain, type WebContents } from 'electron'
import { IpcChannel } from '@adamant/desktop-contract'
import * as api from '../api-client'

const activityRelays = new Map<number, () => void>()

function stopActivity(contents: WebContents) {
  activityRelays.get(contents.id)?.()
  activityRelays.delete(contents.id)
}

export function registerActivityIpc(): void {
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
