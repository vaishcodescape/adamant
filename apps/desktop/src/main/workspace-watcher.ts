import { watch, type FSWatcher } from 'node:fs'
import { type WebContents } from 'electron'
import {
  IpcChannel,
  type WorkspaceFilesChange,
  type WorkspaceWatchResult,
} from '@adamant/desktop-contract'
import { ChangeBatch, classifyChange } from './workspace-watch-rules.mjs'
import { forgetFolderListing, resolveFolder } from './workspace-files'

/**
 * Watches the folders the windows have open and tells them which paths changed on disk: a save
 * from another editor, an agent applying a patch, a formatter, `git checkout`. One recursive
 * watch per folder, whoever asked for it, shared by every window and closed with the last one.
 *
 * Changes are gathered for a moment and sent as one batch, so a tool that writes a hundred
 * files wakes the renderer a few times, not a hundred. The renderer then reads again only what
 * it has open or listed; nothing here reads a file.
 */

const QUIET_MS = 100
const MAX_WAIT_MS = 400
const MAX_PATHS = 500

interface Subscriber {
  readonly contents: WebContents
  /** The folder as each window named it (its query keys use that spelling), with a count. */
  readonly folders: Map<string, number>
}

interface Watch {
  readonly root: string
  watcher: FSWatcher | null
  readonly batch: ChangeBatch
  quietTimer: NodeJS.Timeout | null
  firstChangeAt: number | null
  readonly subscribers: Map<number, Subscriber>
}

const watches = new Map<string, Watch>()
const WINDOWS = process.platform === 'win32'

function flush(entry: Watch): void {
  if (entry.quietTimer !== null) clearTimeout(entry.quietTimer)
  entry.quietTimer = null
  entry.firstChangeAt = null
  if (entry.batch.empty) return
  forgetFolderListing(entry.root)
  const summary = entry.batch.take()
  for (const subscriber of entry.subscribers.values()) {
    if (subscriber.contents.isDestroyed()) continue
    for (const folder of subscriber.folders.keys()) {
      const change: WorkspaceFilesChange = { folder, ...summary }
      subscriber.contents.send(IpcChannel.WorkspaceFilesChanged, change)
    }
  }
}

function schedule(entry: Watch): void {
  const now = Date.now()
  entry.firstChangeAt ??= now
  if (entry.quietTimer !== null) clearTimeout(entry.quietTimer)
  // Quiet for a moment, or waited long enough under a steady stream of writes: send.
  const wait = Math.max(0, Math.min(QUIET_MS, entry.firstChangeAt + MAX_WAIT_MS - now))
  entry.quietTimer = setTimeout(() => flush(entry), wait)
}

function startWatcher(entry: Watch): boolean {
  try {
    const watcher = watch(entry.root, { recursive: true, persistent: false }, (_event, name) => {
      const filename = typeof name === 'string' ? name : null
      if (entry.batch.add(classifyChange(filename, WINDOWS))) schedule(entry)
    })
    watcher.on('error', () => {
      // The folder went away or the system ran out of watches: say everything may have moved,
      // and stop. The renderer falls back to reading on focus.
      stopWatcher(entry)
      entry.batch.add({ kind: 'unknown' })
      flush(entry)
    })
    entry.watcher = watcher
    return true
  } catch {
    return false
  }
}

function stopWatcher(entry: Watch): void {
  entry.watcher?.close()
  entry.watcher = null
  if (entry.quietTimer !== null) clearTimeout(entry.quietTimer)
  entry.quietTimer = null
}

function release(contents: WebContents, root: string, folder: string | null): void {
  const entry = watches.get(root)
  const subscriber = entry?.subscribers.get(contents.id)
  if (entry === undefined || subscriber === undefined) return
  if (folder === null) {
    subscriber.folders.clear()
  } else {
    const count = (subscriber.folders.get(folder) ?? 0) - 1
    if (count > 0) subscriber.folders.set(folder, count)
    else subscriber.folders.delete(folder)
  }
  if (subscriber.folders.size === 0) entry.subscribers.delete(contents.id)
  if (entry.subscribers.size === 0) {
    stopWatcher(entry)
    watches.delete(root)
  }
}

const cleanups = new Set<number>()

export async function watchWorkspaceFolder(
  contents: WebContents,
  folder: string,
): Promise<WorkspaceWatchResult> {
  const { root } = await resolveFolder(folder)
  let entry = watches.get(root)
  if (entry === undefined) {
    entry = {
      root,
      watcher: null,
      batch: new ChangeBatch(MAX_PATHS),
      quietTimer: null,
      firstChangeAt: null,
      subscribers: new Map(),
    }
    watches.set(root, entry)
  }
  const subscriber = entry.subscribers.get(contents.id) ?? { contents, folders: new Map() }
  subscriber.folders.set(folder, (subscriber.folders.get(folder) ?? 0) + 1)
  entry.subscribers.set(contents.id, subscriber)
  if (!cleanups.has(contents.id)) {
    cleanups.add(contents.id)
    // A window that reloads or closes stops counting, whatever it forgot to unwatch. A reload
    // commits before the page's scripts run, so its own watches come after this.
    const dropAll = (): void => {
      for (const watched of [...watches.keys()]) release(contents, watched, null)
    }
    contents.on('did-navigate', dropAll)
    contents.once('destroyed', () => {
      cleanups.delete(contents.id)
      dropAll()
    })
  }
  const watching = entry.watcher !== null || startWatcher(entry)
  return { watching }
}

export async function unwatchWorkspaceFolder(contents: WebContents, folder: string): Promise<void> {
  const { root } = await resolveFolder(folder).catch(() => ({ root: null }))
  if (root !== null) release(contents, root, folder)
}
