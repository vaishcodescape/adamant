import { toast } from 'sonner'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  type AdamantApi,
  type DiffScope,
  type FileSearchResult,
  type WorkspaceDiff,
  type WorkspaceFileContent,
  type WorkspaceFolder,
  type WorkspaceStatus,
  type WorktreeSweep,
} from '@adamant/desktop-contract'
import { isWorkspaceFolderWatched } from '@/hooks/api/use-workspace-watch'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'
import { filesMutationKeys, filesQueryKeys } from '@/lib/query-keys/files'

const DESKTOP_ONLY = 'Folders are available in the desktop app.'

/** Main's sentence without the prefix Electron puts before it. */
async function fromMain<T>(call: Promise<T>, fallback: string): Promise<T> {
  try {
    return await call
  } catch (err) {
    throw new Error(bridgeMessage(err, fallback), { cause: err })
  }
}

// `async` so a missing bridge rejects the query instead of throwing out of `queryFn`.
async function requireBridge(): Promise<AdamantApi> {
  const bridge = desktopBridge()
  if (bridge === null) throw new Error(DESKTOP_ONLY)
  return bridge
}

/**
 * Which folder a workspace view shows, as main sees it. Main answers only for a folder it has
 * in its lists, so an error here means the folder was removed from the list or from disk.
 */
export function useWorkspaceFolderQuery(path: string | null) {
  return useQuery<WorkspaceFolder>({
    queryKey: filesQueryKeys.folder(path ?? ''),
    queryFn: async () =>
      fromMain(
        (await requireBridge()).getWorkspaceFolder(path ?? ''),
        'Could not open that folder.',
      ),
    enabled: path !== null && desktopBridge() !== null,
    retry: false,
  })
}

/**
 * A folder's staged, changed and untracked files. Not polled: git runs once per read, so the
 * panel reads again when it opens, when the window comes back, and on Refresh.
 */
export function useWorkspaceStatusQuery(path: string | null) {
  return useQuery<WorkspaceStatus>({
    queryKey: filesQueryKeys.status(path ?? ''),
    queryFn: async () =>
      fromMain(
        (await requireBridge()).getWorkspaceStatus(path ?? ''),
        'Could not read the changes.',
      ),
    enabled: path !== null && desktopBridge() !== null,
    retry: false,
  })
}

export function useWorkspaceDiffQuery(
  path: string | null,
  scope: DiffScope,
  file: string | null,
  enabled: boolean,
) {
  return useQuery<WorkspaceDiff>({
    queryKey: filesQueryKeys.diff(path ?? '', scope, file),
    queryFn: async () =>
      fromMain(
        (await requireBridge()).getWorkspaceDiff({ folder: path ?? '', scope, path: file }),
        'Could not read the diff.',
      ),
    enabled: enabled && path !== null && desktopBridge() !== null,
    retry: false,
  })
}

export function useWorkspaceSearchQuery(path: string | null, query: string) {
  const trimmed = query.trim()
  return useQuery<FileSearchResult>({
    queryKey: filesQueryKeys.search(path ?? '', trimmed),
    queryFn: async () =>
      fromMain(
        (await requireBridge()).searchWorkspaceFiles(path ?? '', trimmed),
        'Could not search the files.',
      ),
    enabled: trimmed.length > 0 && path !== null && desktopBridge() !== null,
    placeholderData: (previous) => previous,
    retry: false,
  })
}

// How often an open editor checks its file for an outside change when main could not watch its
// folder. A watched folder is checked only when main reports a change (see use-workspace-watch).
const UNWATCHED_CHECK_MS = 4000

/**
 * One file of the folder. `watch` keeps an open editor in step with the disk: the file is read
 * again when main reports it changed, when the window regains focus, and, only for a folder
 * main could not watch, on an interval while the window is visible. The editor session decides
 * what a new revision means for unsaved edits.
 */
export function useWorkspaceFileQuery(path: string | null, file: string, watch = false) {
  return useQuery<WorkspaceFileContent>({
    queryKey: filesQueryKeys.file(path ?? '', file),
    queryFn: async () =>
      fromMain(
        (await requireBridge()).readWorkspaceFile(path ?? '', file),
        'Could not read that file.',
      ),
    enabled: path !== null && desktopBridge() !== null,
    retry: false,
    ...(watch
      ? {
          refetchInterval: () =>
            path !== null &&
            !isWorkspaceFolderWatched(path) &&
            document.visibilityState === 'visible'
              ? UNWATCHED_CHECK_MS
              : false,
          refetchIntervalInBackground: false,
          refetchOnWindowFocus: 'always' as const,
        }
      : {}),
  })
}

/** Shows a file in the file manager. Main refuses one git does not list in the folder. */
export function useWorkspaceFileReveal(): (path: string, file: string) => void {
  const { mutate } = useMutation<void, Error, { path: string; file: string }>({
    mutationKey: filesMutationKeys.reveal(),
    mutationFn: async ({ path, file }) =>
      fromMain(
        (await requireBridge()).revealWorkspaceFile(path, file),
        'Could not show that file.',
      ),
    onError: (error) => toast.error(error.message),
  })
  return (path, file) => mutate({ path, file })
}

/** Re-reads everything the workspace view has read from a folder. */
export function useWorkspaceFilesRefresh(): (path: string) => void {
  const queryClient = useQueryClient()
  return (path) => void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(path) })
}

/** Which worktrees a sweep may remove, and why the others are kept. It removes nothing. */
export function useWorktreeSweepQuery(enabled: boolean) {
  return useQuery<WorktreeSweep>({
    queryKey: filesQueryKeys.sweep(),
    queryFn: async () =>
      fromMain((await requireBridge()).getWorktreeSweep(), 'Could not check the worktrees.'),
    enabled: enabled && desktopBridge() !== null,
    // Opening the dialog always reads afresh: the evidence is only as good as when it was read.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

export interface SweepOutcome {
  readonly removed: ReadonlyArray<string>
  readonly failed: ReadonlyArray<{ readonly path: string; readonly reason: string }>
}

function invalidateAfterSweep(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
  void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees() })
  void queryClient.invalidateQueries({ queryKey: filesQueryKeys.sweep() })
}

/**
 * Removes the chosen worktrees one at a time through `removeWorktree`, which checks each again
 * when it runs: no force, branches kept, nothing outside Adamant's worktrees root. One that
 * fails does not stop the rest; the outcome lists both.
 */
export function useWorktreeSweepMutation() {
  const queryClient = useQueryClient()
  return useMutation<SweepOutcome, Error, ReadonlyArray<string>>({
    mutationKey: filesMutationKeys.sweep(),
    mutationFn: async (paths) => {
      const bridge = await requireBridge()
      const removed: string[] = []
      const failed: Array<{ path: string; reason: string }> = []
      for (const path of paths) {
        try {
          await bridge.removeWorktree(path)
          removed.push(path)
        } catch (err) {
          failed.push({ path, reason: bridgeMessage(err, 'Git could not remove the worktree.') })
        }
      }
      return { removed, failed }
    },
    onSettled: () => invalidateAfterSweep(queryClient),
  })
}
