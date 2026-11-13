import { type DiffScope } from '@adamant/desktop-contract'

/** Keys for the workspace view's reads of a folder. Every one starts with the folder's path. */
export const filesQueryKeys = {
  all: () => ['files'] as const,
  folder: (path: string) => ['files', path, 'folder'] as const,
  /** Everything read from one folder, for a refresh that re-reads all of it. */
  ofFolder: (path: string) => ['files', path] as const,
  status: (path: string) => ['files', path, 'status'] as const,
  diff: (path: string, scope: DiffScope, file: string | null) =>
    ['files', path, 'diff', scope, file ?? ''] as const,
  directory: (path: string, directory: string) => ['files', path, 'directory', directory] as const,
  search: (path: string, query: string) => ['files', path, 'search', query] as const,
  file: (path: string, file: string) => ['files', path, 'file', file] as const,
  sweep: () => ['worktrees', 'sweep'] as const,
}

export const filesMutationKeys = {
  sweep: () => ['mutation', 'worktrees', 'sweep'] as const,
  reveal: () => ['mutation', 'files', 'reveal'] as const,
}
