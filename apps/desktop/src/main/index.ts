// First: the PATH it sets is what every module below spawns its tools with.
import './tool-path.mjs'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, session, shell } from 'electron'
import { applySavedAppIcon } from './app-icon'
import { governBrowserTab } from './browser/tabs'
import { allowMicrophoneOnly, appPageMatcher, guardNavigation } from './harden.mjs'
import { registerIpcHandlers } from './ipc'
import { flushLocalSettings } from './local-settings-file'
import { installLogFile } from './log-file'
import {
  applyGpuPreference,
  configureAppUserModelId,
  configureChromium,
  configureCodeCache,
  startRendererMemorySampler,
} from './performance'
import { installPowerMonitor, releaseSleepBlockers } from './system-power'
import { createTray, disposeTray } from './tray'
import { devServerUrl } from './dev-server.mjs'
import { createMainWindow, rendererEntry } from './window'
import { desktopControlActions } from './agent-control-actions.mjs'
import { startAgentControl, type AgentControl } from './agent-control.mjs'
import { pruneAgentAttachments } from './agent-attachments'
import { LocalHostClient } from './local-host-client'
import { startWebHostBridge, type WebHostBridge } from './web-host-bridge.mjs'
import {
  onCursorKeyChange,
  onOpenRouterKeyChange,
  startSubscriptionSync,
  stopProviderSignIns,
} from './provider-profiles'
import { usageLedgerPath } from './provider-usage-reader'
import { USAGE_LEDGER_ENV } from '../../../../server/agent/providers/usage-ledger.ts'

/** The main window, made again when it has been closed (macOS keeps the app alive without one). */
function mainWindow(): BrowserWindow {
  const [window] = BrowserWindow.getAllWindows()
  return window ?? createMainWindow()
}

// A second launch should focus the running window instead of starting a rival
// instance that fights over the same workspace state.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Chromium reads these once, as it starts, so they come before anything waits on ready.
  configureChromium()
  applyGpuPreference()

  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app.on('web-contents-created', (_event, contents) => {
    // A browser tab's page loads the open web, so it takes the tab policy (browser/tabs.ts)
    // in place of this guard. Only contents the tab manager itself made, in the session only
    // tabs live in, are told apart; the app's own window, and anything else, keeps the guard.
    if (governBrowserTab(contents)) return
    guardNavigation(contents, (href) => shell.openExternal(href))
  })

  app.whenReady().then(async () => {
    installLogFile()
    configureAppUserModelId()
    configureCodeCache()
    installPowerMonitor()
    startRendererMemorySampler()
    // Voice input records from the composer, so the app's own pages may use the microphone;
    // every other permission stays refused, and browser tabs keep their own deny-all session.
    allowMicrophoneOnly(
      session.defaultSession,
      appPageMatcher(devServerUrl(process.env, app.isPackaged), pathToFileURL(rendererEntry).href),
    )
    // The agent's CLI calls back here for heals and settings. If it cannot listen, the app still
    // opens and the turns run without those tools.
    let control: AgentControl | null = null
    try {
      control = await startAgentControl(desktopControlActions())
    } catch (error) {
      console.error(
        'Adamant tools for the agent CLI did not start',
        error instanceof Error ? error.message : error,
      )
    }
    const host = new LocalHostClient(app.getPath('userData'), {
      ...control?.env,
      [USAGE_LEDGER_ENV]: usageLedgerPath(),
    })
    onCursorKeyChange((key) => host.setEnv({ CURSOR_API_KEY: key }))
    onOpenRouterKeyChange((key) => host.setEnv({ OPENROUTER_API_KEY: key }))
    startSubscriptionSync()
    registerIpcHandlers(host)
    // Attachments of prompts that were never sent, or sent long ago, do not pile up.
    void pruneAgentAttachments().catch(() => undefined)
    // Loopback bridge for the Vercel web UI: worktrees and local agents when this app is open.
    let webHost: WebHostBridge | null = null
    try {
      webHost = await startWebHostBridge(host)
      if (webHost) console.info(`[adamant] web host bridge on 127.0.0.1:${webHost.port}`)
    } catch (error) {
      console.error('Web host bridge did not start', error instanceof Error ? error.message : error)
    }
    let quitting = false
    app.on('before-quit', (event) => {
      flushLocalSettings()
      releaseSleepBlockers()
      disposeTray()
      stopProviderSignIns()
      if (quitting) return
      event.preventDefault()
      quitting = true
      void host
        .stop()
        .finally(() => webHost?.close() ?? Promise.resolve())
        .finally(() => control?.close() ?? Promise.resolve())
        .finally(() => app.quit())
    })
    createMainWindow()
    createTray(mainWindow)
    applySavedAppIcon()

    // macOS keeps the process alive after the last window closes.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  // Closing a window leaves repository work alive. Explicit Quit stops the host.
  app.on('window-all-closed', () => {})
}
