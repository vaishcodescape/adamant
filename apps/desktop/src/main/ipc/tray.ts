import { ipcMain } from 'electron'
import { handle } from './handle'
import { IpcChannel } from '@adamant/desktop-contract'
import { setTrayState, trayRendererReady } from '../tray'
import { parseTrayState } from '../tray-menu.mjs'

export function registerTrayIpc(): void {
  // The renderer is untrusted: `parseTrayState` keeps only well-formed, length-capped text.
  handle(IpcChannel.TraySetState, (_event, state: unknown) => {
    setTrayState(parseTrayState(state))
  })
  ipcMain.on(IpcChannel.TrayReady, (event) => trayRendererReady(event.sender))
}
