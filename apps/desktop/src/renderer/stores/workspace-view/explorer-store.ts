import { create } from 'zustand'

/**
 * What the explorer is asking the person for: a name for a new file or folder, a new path for a
 * rename or move, or a yes to a delete. One request at a time, shared by the tree's rows, its
 * context menus and the panel header, which all open the same dialogs.
 */
interface NewEntryRequest {
  readonly folder: string
  /** Where the new entry goes ('' is the top); the dialog starts with it filled in. */
  readonly directory: string
}

interface EntryRequest {
  readonly folder: string
  readonly path: string
  readonly isDirectory: boolean
}

export type ExplorerRequest =
  | ({ readonly kind: 'new-file' } & NewEntryRequest)
  | ({ readonly kind: 'new-folder' } & NewEntryRequest)
  | ({ readonly kind: 'rename' } & EntryRequest)
  | ({ readonly kind: 'delete' } & EntryRequest)

interface ExplorerState {
  readonly request: ExplorerRequest | null
  readonly ask: (request: ExplorerRequest) => void
  readonly dismiss: () => void
}

export const useExplorerStore = create<ExplorerState>()((set) => ({
  request: null,
  ask: (request) => set({ request }),
  dismiss: () => set({ request: null }),
}))
