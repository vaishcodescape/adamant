import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  IpcChannel,
  type AppInfo,
  type AuthLoginProgress,
  type AuthUser,
  type GithubInstallPollArgs,
  type GithubInstallProgress,
} from '@adamant/shared'
import { getCurrentUser, initAuthDeps, loadStoredToken, login, logout } from './auth'
import {
  checkOnboarding,
  clearOnboardingDismissal,
  dismissOnboarding,
  getInstallUrl,
  initGithubDeps,
  listRepositoriesOrThrow,
  startInstallPoll,
} from './github'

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

  // Wire Electron globals and real FS into the GitHub service.
  initGithubDeps({
    fetch: globalThis.fetch,
    shellOpenExternal: (url) => shell.openExternal(url),
    onboardingFilePath: () => join(app.getPath('userData'), 'onboarding.json'),
    readOnboardingFile: (path) => readFileSync(path, 'utf8'),
    writeOnboardingFile: (path, content) => writeFileSync(path, content, 'utf8'),
    pollIntervalMs: 3_000,
    apiUrl: () => process.env['ADAMANT_API_URL'] ?? 'https://api.adamant.dev',
    getToken: () => loadStoredToken(),
  })

  // Per-window AbortController for install polls. Keyed by webContents ID so
  // navigating away or reloading cancels the current poll automatically.
  const activePollControllers = new Map<number, AbortController>()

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
    // Cancel any in-flight install poll and clear the dismissal flag so the
    // wizard reappears after a fresh sign-in.
    for (const [, ac] of activePollControllers) ac.abort()
    activePollControllers.clear()
    clearOnboardingDismissal()
  })

  // auth:get-user — returns the authenticated user or null; never throws.
  ipcMain.handle(IpcChannel.AuthGetUser, async (_event): Promise<AuthUser | null> => {
    return getCurrentUser()
  })

  // -------------------------------------------------------------------------
  // GitHub App installation handlers
  // -------------------------------------------------------------------------

  // github:get-install-url — fetches the App installation URL from the backend.
  ipcMain.handle(IpcChannel.GithubGetInstallUrl, async (): Promise<{ url: string }> => {
    return getInstallUrl()
  })

  // github:list-repositories — returns all repositories known to this deployment.
  ipcMain.handle(
    IpcChannel.GithubListRepositories,
    async (): Promise<{ repositories: Awaited<ReturnType<typeof listRepositoriesOrThrow>> }> => {
      return { repositories: await listRepositoriesOrThrow() }
    },
  )

  // github:start-install-poll — opens the browser then polls for new repos.
  //
  // Accepts { snapshotIds } validated manually. Aborts any existing poll for the
  // same window before starting a new one.
  function parsePollArgs(raw: unknown): GithubInstallPollArgs {
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !Array.isArray((raw as Record<string, unknown>)['snapshotIds'])
    ) {
      throw new Error('Invalid arguments: snapshotIds must be an array')
    }
    const ids: unknown[] = (raw as { snapshotIds: unknown[] }).snapshotIds
    if (ids.length > 10_000) {
      throw new Error('Invalid arguments: snapshotIds exceeds maximum length')
    }
    for (const id of ids) {
      if (typeof id !== 'string' || id.length === 0) {
        throw new Error('Invalid arguments: each snapshotId must be a non-empty string')
      }
    }
    return { snapshotIds: ids as string[] }
  }

  ipcMain.handle(
    IpcChannel.GithubStartInstallPoll,
    async (event, rawArgs: unknown): Promise<void> => {
      const args = parsePollArgs(rawArgs)

      const senderId = event.sender.id

      // Cancel and replace any existing poll for this window.
      activePollControllers.get(senderId)?.abort()
      const ac = new AbortController()
      activePollControllers.set(senderId, ac)

      // Push progress ticks to the originating window while the poll runs.
      const win = BrowserWindow.fromWebContents(event.sender)
      const sendProgress = (p: GithubInstallProgress) => {
        win?.webContents.send(IpcChannel.GithubInstallProgress, p)
      }

      try {
        await startInstallPoll({
          snapshotIds: args.snapshotIds,
          signal: ac.signal,
          onProgress: (secondsRemaining) => sendProgress({ secondsRemaining }),
        })
        // Detection succeeded — clear the dismissed flag so the wizard does
        // not appear again unless repositories are later removed.
        clearOnboardingDismissal()
      } finally {
        // Remove only if this is still the current controller for this window.
        if (activePollControllers.get(senderId) === ac) {
          activePollControllers.delete(senderId)
        }
      }
    },
  )

  // github:cancel-install-poll — cancels any in-flight poll for this window.
  ipcMain.handle(IpcChannel.GithubCancelInstallPoll, (event): void => {
    const ac = activePollControllers.get(event.sender.id)
    if (ac) {
      ac.abort()
      activePollControllers.delete(event.sender.id)
    }
  })

  // github:dismiss-onboarding — persists the user's "Skip for now" choice.
  ipcMain.handle(IpcChannel.GithubDismissOnboarding, (): void => {
    dismissOnboarding()
  })

  // github:check-onboarding — returns combined repo + dismissal status.
  ipcMain.handle(IpcChannel.GithubCheckOnboarding, async () => {
    return checkOnboarding()
  })
}
