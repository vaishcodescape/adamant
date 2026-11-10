import { BrowserWindow, ipcMain, nativeTheme } from 'electron'
import { IpcChannel } from '@adamant/shared'
import { saveChromeColors } from '../local-settings-file'
import { chromeColors } from '../local-settings.mjs'

export function registerWindowIpc(): void {
  // Ported from traycer clients/desktop/src/electron-main/app/window-effects.ts (MIT): the
  // overlay's colours are fixed at window creation, so the renderer pushes its theme here.
  ipcMain.handle(IpcChannel.SetChromeColors, (event, value: unknown) => {
    const colors = chromeColors(value)
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    // Saved for the next launch's `backgroundColor`, so the window never opens in the wrong mode.
    saveChromeColors(colors)
    // Chromium clears to this colour while the renderer reloads.
    window.setBackgroundColor(colors.color)
    if (process.platform !== 'win32' && process.platform !== 'linux') return
    window.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor })
    // Linux native menus follow the chosen mode; "system" leaves the OS signal alone.
    if (process.platform === 'linux') nativeTheme.themeSource = colors.themeSource
  })
}
