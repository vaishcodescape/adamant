// The rows a lazy file tree draws, from the directory listings read so far. Pure and free of
// runtime imports, so node:test loads it as it is.
import type { DirectoryEntry, DirectoryListing } from '@adamant/desktop-contract'

export type FileTreeRow =
  | {
      readonly kind: 'entry'
      readonly entry: DirectoryEntry
      readonly depth: number
      /** A directory whose children are shown under it. Always false for a file. */
      readonly expanded: boolean
    }
  /** An open directory whose listing has not arrived. */
  | { readonly kind: 'loading'; readonly directory: string; readonly depth: number }
  /** An open directory whose listing failed. */
  | { readonly kind: 'error'; readonly directory: string; readonly depth: number }
  /** An open directory that holds more than main listed. */
  | { readonly kind: 'truncated'; readonly directory: string; readonly depth: number }

/** What the tree knows about one directory: its listing, or why there is none yet. */
export type DirectoryState =
  | { readonly state: 'ready'; readonly listing: DirectoryListing }
  | { readonly state: 'loading' }
  | { readonly state: 'error' }

// A tree deeper than this is a link loop or a generated folder; past it, nothing more opens.
const MAX_DEPTH = 64

/**
 * Walks from the top: each listed entry is a row, and an expanded directory's own rows follow
 * it, or a row that says it is loading or failed. `read` answers for a directory ('' is the top).
 */
export function fileTreeRows(
  read: (directory: string) => DirectoryState,
  expanded: ReadonlySet<string>,
): FileTreeRow[] {
  const rows: FileTreeRow[] = []
  const walk = (directory: string, depth: number): void => {
    const state = read(directory)
    if (state.state === 'loading') {
      rows.push({ kind: 'loading', directory, depth })
      return
    }
    if (state.state === 'error') {
      rows.push({ kind: 'error', directory, depth })
      return
    }
    for (const entry of state.listing.entries) {
      const open = entry.kind === 'directory' && expanded.has(entry.path) && depth < MAX_DEPTH
      rows.push({ kind: 'entry', entry, depth, expanded: open })
      if (open) walk(entry.path, depth + 1)
    }
    if (state.listing.truncated) rows.push({ kind: 'truncated', directory, depth })
  }
  walk('', 0)
  return rows
}
