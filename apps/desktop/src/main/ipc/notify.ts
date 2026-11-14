import { BrowserWindow, ipcMain, Notification, shell, type WebContents } from 'electron'
import { handle } from './handle'
import { IpcChannel, type NotificationActivation } from '@adamant/desktop-contract'
import { admitNotification, notificationSettingsUrl, parseDesktopNotification } from '../notify.mjs'
import { createMainWindow } from '../window'

/** The most notifications held at once; an older one still shows, but a click on it is lost. */
const HELD_LIMIT = 50
/**
 * Notifications that are on screen or in the notification centre. Electron drops a
 * `Notification` nothing refers to, and its click handler goes with it.
 */
const held = new Set<Notification>()
/** Renderers that have subscribed to clicks, by `webContents.id`. */
const listening = new Set<number>()
/** Clicks made before any renderer was listening: the window was loading, or closed. */
let pending: NotificationActivation[] = []
/** When the last minute's notifications were shown, for `admitNotification`. */
let shownAt: number[] = []

function hold(notification: Notification): void {
  held.add(notification)
  for (const oldest of held) {
    if (held.size <= HELD_LIMIT) break
    held.delete(oldest)
  }
}

/**
 * A click arrives while the app is in the background, and the renderer that opens the heal lives
 * in the main window, so the window comes forward first. With no renderer listening yet (macOS
 * keeps the app alive with its window closed) the click waits for one.
 */
function activate(activation: NotificationActivation): void {
  const window = BrowserWindow.getAllWindows()[0] ?? createMainWindow()
  if (window.isMinimized()) window.restore()
  if (!window.isVisible()) window.show()
  window.focus()
  if (listening.has(window.webContents.id)) {
    window.webContents.send(IpcChannel.NotifyActivated, activation)
    return
  }
  pending = [...pending, activation].slice(-5)
}

/** A renderer subscribed: it gets whatever was clicked while nobody was listening. */
function rendererReady(contents: WebContents): void {
  if (!listening.has(contents.id)) {
    const id = contents.id
    listening.add(id)
    contents.once('destroyed', () => listening.delete(id))
  }
  const waiting = pending
  pending = []
  for (const activation of waiting) contents.send(IpcChannel.NotifyActivated, activation)
}

export function registerNotifyIpc(): void {
  // The renderer is untrusted: `parseDesktopNotification` keeps only capped plain text, and a
  // click can do nothing but bring the window forward and name a run id back to the renderer.
  handle(IpcChannel.NotifyShow, (_event, value: unknown): boolean => {
    const request = parseDesktopNotification(value)
    if (!Notification.isSupported()) return false
    const admission = admitNotification(shownAt, Date.now())
    shownAt = admission.shownAt
    if (!admission.allowed) return false
    const notification = new Notification({ title: request.title, body: request.body })
    hold(notification)
    notification.on('click', () => {
      held.delete(notification)
      activate({ runId: request.runId })
    })
    notification.on('close', () => held.delete(notification))
    notification.on('failed', () => held.delete(notification))
    notification.show()
    return true
  })

  ipcMain.on(IpcChannel.NotifyReady, (event) => rendererReady(event.sender))

  // Takes nothing from the renderer: the address is chosen in main, per platform.
  handle(IpcChannel.NotifyOpenSystemSettings, async (): Promise<boolean> => {
    const url = notificationSettingsUrl(process.platform)
    if (url === null) return false
    await shell.openExternal(url)
    return true
  })
}
