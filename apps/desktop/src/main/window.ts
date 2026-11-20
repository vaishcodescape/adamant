import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, screen } from 'electron'
import { devServerUrl } from './dev-server.mjs'
import { savedChromeColors } from './local-settings-file'
import {
  loadWindowPlacement,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  type WindowPlacement,
} from './window-placement'

const preloadScript = join(__dirname, '../preload/index.js')
/** The bundled renderer page, also how the permission policy recognises the app's own pages. */
export const rendererEntry = join(__dirname, '../renderer/index.html')

// The dark shell, used until the renderer has reported its theme once.
const FALLBACK_COLOR = '#0b0b0d'
const FALLBACK_SYMBOL_COLOR = '#e5e5e5'
// The renderer's title band is 40px tall; the native controls match it.
const TITLE_BAND_HEIGHT = 40
const GEOMETRY_FILE = 'window-geometry.json'
const GEOMETRY_WRITE_DELAY_MS = 350

function geometryPath(): string {
  return join(app.getPath('userData'), GEOMETRY_FILE)
}

function readGeometry(): string | null {
  try {
    return readFileSync(geometryPath(), 'utf8')
  } catch {
    return null
  }
}

function placementForLaunch(): WindowPlacement {
  return loadWindowPlacement(
    readGeometry(),
    screen.getAllDisplays().map((display) => display.workArea),
  )
}

/** Remembers where the window was, so the next launch opens there instead of maximized again. */
function rememberGeometry(window: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const write = (): void => {
    timer = null
    if (window.isDestroyed()) return
    const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds()
    const path = geometryPath()
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(`${path}.tmp`, JSON.stringify({ ...bounds, maximized: window.isMaximized() }))
      renameSync(`${path}.tmp`, path)
    } catch (cause) {
      console.error('Could not save window geometry', cause)
    }
  }
  const schedule = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(write, GEOMETRY_WRITE_DELAY_MS)
  }
  window.on('resize', schedule)
  window.on('move', schedule)
  window.on('maximize', schedule)
  window.on('unmaximize', schedule)
  window.on('close', () => {
    if (timer !== null) clearTimeout(timer)
    write()
  })
}

export function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const hasOverlayControls = process.platform === 'win32' || process.platform === 'linux'
  const chrome = savedChromeColors()
  const color = chrome?.color ?? FALLBACK_COLOR
  const placement = placementForLaunch()

  // macOS keeps its traffic lights over the renderer's title band; Windows and Linux draw the
  // band themselves and keep native min/max/close through Window Controls Overlay.
  const window = new BrowserWindow({
    width: placement.width,
    height: placement.height,
    ...(placement.origin === null ? {} : placement.origin),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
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
      // Covered (macOS), minimised or hidden, the window stops drawing and its timers slow, as a
      // background tab's do. Nothing needs it awake: see performance.ts.
      backgroundThrottling: true,
    },
  })

  if (process.platform === 'linux') {
    // The menu stays attached for its roles and accelerators; the renderer draws the visible one.
    window.setMenuBarVisibility(false)
  }

  rememberGeometry(window)

  // Showing only once the first frame is painted avoids a white flash. The first
  // launch fills the work area; a saved window comes back as it was.
  window.once('ready-to-show', () => {
    if (placement.maximized) window.maximize()
    window.show()
  })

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
