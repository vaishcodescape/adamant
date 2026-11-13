import { join } from 'node:path'
import {
  app,
  type BrowserWindow,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import { IpcChannel, type TrayCommand, type TrayState } from '@adamant/desktop-contract'
import { logFilePath } from './log-file'
import {
  EMPTY_TRAY_STATE,
  trayIconFile,
  trayMenuItems,
  trayTooltip,
  type TrayAction,
  type TrayMenuItem,
} from './tray-menu.mjs'

let tray: Tray | null = null
let state: TrayState = EMPTY_TRAY_STATE
let openMainWindow: (() => BrowserWindow) | null = null
/** Renderers that have subscribed to commands, by `webContents.id`. */
const listening = new Set<number>()
/** Commands chosen before any renderer was listening: the window was loading, or closed. */
let pending: TrayCommand[] = []

function trayDir(): string {
  // Shipped: `<resources>/tray` (electron-builder.yml). Development: the source folder.
  return app.isPackaged
    ? join(process.resourcesPath, 'tray')
    : join(app.getAppPath(), 'apps', 'desktop', 'resources', 'tray')
}

function trayImage(): Electron.NativeImage {
  const asset = trayIconFile(process.platform, nativeTheme.shouldUseDarkColorsForSystemIntegratedUI)
  // `createFromPath` picks up the `@2x` file beside it.
  const image = nativeImage.createFromPath(join(trayDir(), asset.file))
  if (asset.template) image.setTemplateImage(true)
  return image
}

function showMainWindow(): BrowserWindow | null {
  if (openMainWindow === null) return null
  const window = openMainWindow()
  if (window.isMinimized()) window.restore()
  if (!window.isVisible()) window.show()
  window.focus()
  return window
}

function deliver(contents: WebContents, commands: readonly TrayCommand[]): void {
  for (const command of commands) contents.send(IpcChannel.TrayCommand, command)
}

/**
 * Menu commands fire while the app is in the background, and the renderer that carries them out
 * lives in the main window, so the window comes forward first. With no renderer listening yet
 * (macOS keeps the app alive with its window closed) the command waits for one.
 */
function runCommand(command: TrayCommand): void {
  const window = showMainWindow()
  if (window !== null && listening.has(window.webContents.id)) {
    deliver(window.webContents, [command])
    return
  }
  pending = [...pending, command].slice(-5)
}

function run(action: TrayAction): void {
  switch (action.kind) {
    case 'show':
      showMainWindow()
      return
    case 'command':
      runCommand(action.command)
      return
    case 'open-logs':
      shell.showItemInFolder(logFilePath())
      return
    case 'quit':
      app.quit()
      return
  }
}

function menuOption(item: TrayMenuItem): MenuItemConstructorOptions {
  if (item.type === 'separator') return { type: 'separator' }
  const { action } = item
  return {
    label: item.label,
    enabled: item.enabled,
    ...(item.submenu === null ? {} : { submenu: item.submenu.map(menuOption) }),
    ...(action === null ? {} : { click: () => run(action) }),
  }
}

function rebuild(): void {
  // State is pushed from the renderer and can land during quit, after the tray is gone; Electron
  // throws on any call into a destroyed tray.
  if (tray === null || tray.isDestroyed()) return
  tray.setToolTip(trayTooltip(state))
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuItems(state).map(menuOption)))
}

/** Puts the icon in the menu bar. `open` returns the main window, creating it when there is none. */
export function createTray(open: () => BrowserWindow): void {
  if (tray !== null) return
  openMainWindow = open
  const image = trayImage()
  if (image.isEmpty()) {
    // A missing asset must not stop the app; it runs without a menu-bar icon.
    console.error(`[tray] no icon in ${trayDir()}; the menu-bar icon is not shown`)
    return
  }
  tray = new Tray(image)
  // macOS opens the menu on a click by itself; elsewhere a left click brings the window forward.
  if (process.platform !== 'darwin') tray.on('click', () => void showMainWindow())
  nativeTheme.on('updated', refreshImage)
  rebuild()
}

function refreshImage(): void {
  if (tray === null || tray.isDestroyed() || process.platform === 'darwin') return
  tray.setImage(trayImage())
}

export function setTrayState(next: TrayState): void {
  state = next
  rebuild()
}

/** A renderer subscribed: it gets whatever was chosen while nobody was listening. */
export function trayRendererReady(contents: WebContents): void {
  if (!listening.has(contents.id)) {
    const id = contents.id
    listening.add(id)
    contents.once('destroyed', () => listening.delete(id))
  }
  const waiting = pending
  pending = []
  deliver(contents, waiting)
}

export function disposeTray(): void {
  nativeTheme.removeListener('updated', refreshImage)
  if (tray !== null && !tray.isDestroyed()) tray.destroy()
  tray = null
}
