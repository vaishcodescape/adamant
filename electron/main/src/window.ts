import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { devServerUrl } from './dev-server.mjs'
import { savedChromeColors } from './local-settings-file'

const preloadScript = join(__dirname, '../../preload/dist/index.js')
const rendererEntry = join(__dirname, '../../adamant/dist/index.html')

// Traycer's dark shell, used until the renderer has reported its theme once.
const FALLBACK_COLOR = '#0b0b0d'
const FALLBACK_SYMBOL_COLOR = '#e5e5e5'
// The renderer's title band is 40px tall; the native controls match it.
const TITLE_BAND_HEIGHT = 40

export function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const hasOverlayControls = process.platform === 'win32' || process.platform === 'linux'
  const chrome = savedChromeColors()
  const color = chrome?.color ?? FALLBACK_COLOR

  // Window chrome after traycer clients/desktop/src/electron-main/windows/window-factory.ts (MIT):
  // macOS keeps its traffic lights over the renderer's title band; Windows and Linux draw the
  // band themselves and keep native min/max/close through Window Controls Overlay.
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Painted before the renderer is, so the first frame is already the saved theme's colour.
    backgroundColor: color,
    titleBarStyle: isMac ? 'hiddenInset' : hasOverlayControls ? 'hidden' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 12, y: 12 } } : {}),
    // `true` on macOS ignores colour and height but turns on the Window Controls Overlay API, so
    // the renderer can read the traffic lights' geometry from `env(titlebar-area-*)`.
    ...(hasOverlayControls
      ? {
          titleBarOverlay: {
            color,
            symbolColor: chrome?.symbolColor ?? FALLBACK_SYMBOL_COLOR,
            height: TITLE_BAND_HEIGHT,
          },
        }
      : isMac
        ? { titleBarOverlay: true }
        : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadScript,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  if (process.platform === 'linux') {
    // The menu stays attached for its roles and accelerators; the renderer draws the visible one.
    window.setMenuBarVisibility(false)
  }

  // Showing only once the first frame is painted avoids a white flash.
  window.once('ready-to-show', () => window.show())

  const devUrl = devServerUrl(process.env, app.isPackaged)
  if (devUrl) {
    void window.loadURL(devUrl)
    if (process.env.DEBUG_DEVTOOLS) {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  } else {
    void window.loadFile(rendererEntry)
  }

  return window
}
