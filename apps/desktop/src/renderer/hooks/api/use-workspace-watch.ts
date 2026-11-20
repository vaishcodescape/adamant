import { useEffect } from 'react'
import { type WorkspaceFilesChange } from '@adamant/desktop-contract'
import { desktopBridge } from '@/lib/api/data-client'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { staleReads } from '@/lib/workspace/watch-invalidation'

// Folders main is watching for this window, with how many views asked. An open editor whose
// folder is not here (main could not watch it) falls back to checking its file on an interval.
// Counted, because a workspace and its chat's composer strip can watch the same folder: the one
// that goes away first must not mark the folder unwatched for the other.
const watched = new Map<string, number>()

export function isWorkspaceFolderWatched(folder: string): boolean {
  return (watched.get(folder) ?? 0) > 0
}

/** Reads again what a batch of disk changes made stale, and nothing else. */
function applyChange(change: WorkspaceFilesChange): void {
  const { folder } = change
  const stale = staleReads(change)
  if (stale.everything) {
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
    return
  }
  for (const file of stale.files) {
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.file(folder, file), exact: true })
  }
  for (const directory of stale.directories) {
    void queryClient.invalidateQueries({
      queryKey: filesQueryKeys.directory(folder, directory),
      exact: true,
    })
  }
  if (stale.status) {
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.status(folder) })
    void queryClient.invalidateQueries({ queryKey: [...filesQueryKeys.ofFolder(folder), 'diff'] })
    void queryClient.invalidateQueries({ queryKey: [...filesQueryKeys.ofFolder(folder), 'search'] })
  }
  if (stale.folder) {
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.folder(folder), exact: true })
  }
}

let listening: (() => void) | null = null
let listeners = 0

/**
 * Keeps a workspace's reads in step with its folder on disk while the workspace is on screen:
 * the file tree, the changes, and every open editor. Main watches the folder and says which
 * paths changed; only those reads run again.
 */
export function useWorkspaceWatch(folder: string | null): void {
  useEffect(() => {
    const bridge = desktopBridge()
    if (folder === null || bridge === null) return
    listeners += 1
    listening ??= bridge.onWorkspaceFilesChanged(applyChange)
    let active = true
    let counted = false
    void bridge
      .watchWorkspaceFolder(folder)
      .then((result) => {
        if (active && result.watching) {
          watched.set(folder, (watched.get(folder) ?? 0) + 1)
          counted = true
        }
        // Whatever changed before the watch began is read once now.
        // Reads already on their way are left to finish rather than started twice.
        if (active) {
          void queryClient.invalidateQueries(
            { queryKey: filesQueryKeys.ofFolder(folder) },
            { cancelRefetch: false },
          )
        }
      })
      .catch(() => {
        // An unknown folder is reported by its own reads; without a watch, editors poll.
      })
    return () => {
      active = false
      if (counted) {
        const left = (watched.get(folder) ?? 1) - 1
        if (left > 0) watched.set(folder, left)
        else watched.delete(folder)
      }
      // Main counts watches per folder too, so this releases only this view's.
      bridge.unwatchWorkspaceFolder(folder)
      listeners -= 1
      if (listeners === 0) {
        listening?.()
        listening = null
      }
    }
  }, [folder])
}
