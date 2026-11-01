import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { IpcChannel, type AppInfo, type AuthLoginProgress, type AuthUser } from '@adamant/shared'
import { getCurrentUser, initAuthDeps, login, logout } from './auth'

export function registerIpcHandlers(): void {
  // Wire the Electron globals into the auth service before any handler runs.
  initAuthDeps({
    fetch: globalThis.fetch,
    shellOpenExternal: (url) => shell.openExternal(url),
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
    encryptString: (token) => safeStorage.encryptString(token),
    decryptString: (encrypted) => safeStorage.decryptString(encrypted),
    tokenFilePath: () => join(app.getPath('userData'), 'session.enc'),
    pollIntervalMs: 2_000,
  })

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

  // Holds the cancel function for the in-flight login, if any.
  let cancelCurrentLogin: (() => void) | null = null

  // auth:login — starts the GitHub CLI device-flow.
  //
  // No arguments are accepted from the renderer (it is untrusted and has
  // nothing to contribute to this flow). The user-code is pushed via the
  // auth:login-progress channel so the renderer can show it while the
  // browser is open. Resolves with AuthUser or rejects with an Error.
  ipcMain.handle(IpcChannel.AuthLogin, (_event): Promise<AuthUser> => {
    // Cancel any previous in-flight login (e.g. renderer was reloaded).
    cancelCurrentLogin?.()
    cancelCurrentLogin = null

    return login((progress) => {
      cancelCurrentLogin = progress.cancel

      // Push the user-code to every open renderer window.
      const update: AuthLoginProgress = { userCode: progress.userCode }
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IpcChannel.AuthLoginProgress, update)
      }
    }).finally(() => {
      cancelCurrentLogin = null
    }) as Promise<AuthUser>
  })

  // auth:login-cancel — cancels an in-flight login.
  ipcMain.handle(IpcChannel.AuthLoginCancel, (_event): void => {
    cancelCurrentLogin?.()
    cancelCurrentLogin = null
  })

  // auth:logout — revokes the server session and clears safeStorage.
  ipcMain.handle(IpcChannel.AuthLogout, async (_event): Promise<void> => {
    await logout()
  })

  // auth:get-user — returns the authenticated user or null; never throws.
  ipcMain.handle(IpcChannel.AuthGetUser, async (_event): Promise<AuthUser | null> => {
    return getCurrentUser()
  })
}
