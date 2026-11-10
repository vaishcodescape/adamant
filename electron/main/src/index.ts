import { app, BrowserWindow, session, shell } from 'electron'
import { denyPermissions, guardNavigation } from './harden.mjs'
import { registerIpcHandlers } from './ipc'
import { createMainWindow } from './window'
import { LocalHostClient } from './local-host-client'

// A second launch should focus the running window instead of starting a rival
// instance that fights over the same workspace state.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app.on('web-contents-created', (_event, contents) => {
    guardNavigation(contents, (href) => shell.openExternal(href))
  })

  app.whenReady().then(() => {
    denyPermissions(session.defaultSession)
    const host = new LocalHostClient(app.getPath('userData'))
    registerIpcHandlers(host)
    let quitting = false
    app.on('before-quit', (event) => {
      if (quitting) return
      event.preventDefault()
      quitting = true
      void host.stop().finally(() => app.quit())
    })
    createMainWindow()

    // macOS keeps the process alive after the last window closes.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  // Closing a window leaves repository work alive. Explicit Quit stops the host.
  app.on('window-all-closed', () => {})
}
