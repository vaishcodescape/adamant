import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, nativeImage } from 'electron'
import { DEFAULT_APP_ICON, type AppIconId } from '@adamant/desktop-contract'
import { savedAppIconId } from './app-icon-id.mjs'

/**
 * The app icon the user chose in Settings. The icon is set while the app runs (the Dock tile on
 * macOS, each window's icon elsewhere) and set again at every launch; a closed app shows the
 * icon it was packaged with, which is the limit of what an app can change about itself without
 * a system plug-in.
 */

const choiceFile = () => join(app.getPath('userData'), 'app-icon.json')

function iconsDir(): string {
  // Shipped: `<resources>/app-icons` (electron-builder.yml). Development: the source folder.
  return app.isPackaged
    ? join(process.resourcesPath, 'app-icons')
    : join(app.getAppPath(), 'apps', 'desktop', 'resources', 'app-icons')
}

export function savedAppIcon(): AppIconId {
  let raw: string | null
  try {
    raw = readFileSync(choiceFile(), 'utf8')
  } catch {
    raw = null
  }
  return savedAppIconId(raw, DEFAULT_APP_ICON)
}

function apply(id: AppIconId): void {
  const image = nativeImage.createFromPath(join(iconsDir(), `${id}.png`))
  if (image.isEmpty()) {
    console.error(`[app-icon] no image for "${id}" in ${iconsDir()}`)
    return
  }
  if (process.platform === 'darwin') {
    app.dock?.setIcon(image)
    return
  }
  for (const window of BrowserWindow.getAllWindows()) window.setIcon(image)
}

/** Called once the app is ready. Windows opened later on Windows and Linux get the icon too. */
export function applySavedAppIcon(): void {
  const id = savedAppIcon()
  if (process.platform !== 'darwin') {
    app.on('browser-window-created', (_event, window) => {
      const image = nativeImage.createFromPath(join(iconsDir(), `${savedAppIcon()}.png`))
      if (!image.isEmpty()) window.setIcon(image)
    })
  }
  // A packaged macOS app already shows the default from its bundle; `electron .` shows
  // Electron's, so development always sets it.
  if (app.isPackaged && process.platform === 'darwin' && id === DEFAULT_APP_ICON) return
  apply(id)
}

export function setAppIcon(id: AppIconId): AppIconId {
  try {
    writeFileSync(choiceFile(), JSON.stringify({ id }))
  } catch (cause) {
    // The icon still changes for this run; it just will not be remembered.
    console.error('[app-icon] could not save the choice', cause)
  }
  apply(id)
  return id
}
