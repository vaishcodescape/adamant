import { BrowserWindow, powerMonitor, powerSaveBlocker, type WebContents } from 'electron'
import { IpcChannel } from '@adamant/desktop-contract'
import { reconnectActivityStreams } from './api-client'
import { createSleepBlocker } from './power-rules.mjs'

// How the app follows the machine's power: it holds the computer awake only while a window has
// work running and asked for it, and it picks up again at once when the computer wakes.

const blocker = createSleepBlocker(powerSaveBlocker, (message) => console.info(message))
const watched = new Set<number>()

/**
 * A window's wish to keep the computer awake. The first wish from a window also watches it, so
 * a window that closes, or whose renderer dies, lets go: a gone renderer cannot say `false`.
 */
export function setSleepBlocked(contents: WebContents, blocked: boolean): void {
  const owner = contents.id
  if (!watched.has(owner)) {
    watched.add(owner)
    const release = (): void => {
      contents.off('destroyed', release)
      contents.off('render-process-gone', release)
      watched.delete(owner)
      blocker.release(owner)
    }
    contents.once('destroyed', release)
    contents.once('render-process-gone', release)
  }
  blocker.set(owner, blocked)
}

/** On quit: the assertion never outlives the app. */
export function releaseSleepBlockers(): void {
  blocker.releaseAll()
}

/**
 * Wake handling. A connection held across a sleep may be half open and never notice, so the
 * activity streams reconnect on resume, and each window is told to read its data again rather
 * than show what it knew before the lid closed. On macOS a machine can wake behind its lock
 * screen; the unlock that follows is when the person is back, so it refreshes too.
 */
export function installPowerMonitor(): void {
  const wake = (reason: string): void => {
    console.info(`[power] ${reason}: reconnecting and refreshing`)
    reconnectActivityStreams()
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IpcChannel.SystemWake)
    }
  }
  powerMonitor.on('suspend', () => console.info('[power] the computer is going to sleep'))
  powerMonitor.on('resume', () => wake('the computer woke'))
  powerMonitor.on('unlock-screen', () => wake('the screen was unlocked'))
}
