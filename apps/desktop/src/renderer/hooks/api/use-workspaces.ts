import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  type AdamantApi,
  type CreateWorktreeRequest,
  type Workspace,
  type Worktree,
  type WorktreeListing,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { mutationKeys, queryKeys } from '@/lib/query-keys'
import { filesQueryKeys } from '@/lib/query-keys/files'

const EMPTY_LISTING: WorktreeListing = { root: '', groups: [] }

/** Whether folders and worktrees can be reached at all: they live in the desktop app's main. */
export function workspacesAvailable(): boolean {
  return desktopBridge() !== null
}

// `async` so a missing bridge rejects the mutation instead of throwing out of `mutationFn`.
async function requireBridge(): Promise<AdamantApi> {
  const bridge = desktopBridge()
  if (bridge === null) throw new Error('Folders and worktrees are available in the desktop app.')
  return bridge
}

/** Main's sentence without the prefix Electron puts before it. */
async function fromMain<T>(call: Promise<T>, fallback: string): Promise<T> {
  try {
    return await call
  } catch (err) {
    throw new Error(bridgeMessage(err, fallback), { cause: err })
  }
}

function invalidateLists(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
  void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees() })
}

/**
 * The lists, and every folder read. Main answers a folder read only for a folder in its list,
 * so a read made before the folder was added (or after it was removed) holds a stale refusal.
 */
export function invalidateListsAndFolders(queryClient: QueryClient): void {
  invalidateLists(queryClient)
  void queryClient.invalidateQueries({ queryKey: filesQueryKeys.all() })
}

/**
 * Re-reads folders and worktrees from disk. The lists are not polled: branches and change counts
 * move outside the app, so the surfaces that show them ask again when they open.
 */
export function useWorkspacesRefresh(): () => void {
  const queryClient = useQueryClient()
  return () => invalidateLists(queryClient)
}

/** The repository folders the user added, each with its current branch. */
export function useWorkspacesQuery() {
  return useQuery<Workspace[]>({
    queryKey: queryKeys.workspaces(),
    queryFn: () => {
      const bridge = desktopBridge()
      if (bridge === null) return []
      return fromMain(bridge.listWorkspaces(), 'Could not load your folders.')
    },
    retry: false,
  })
}

/**
 * Every worktree of every folder, with change counts. This runs `git status` once per worktree,
 * so a surface that does not show them yet passes `enabled: false`.
 */
export function useWorktreesQuery(options: { readonly enabled: boolean }) {
  return useQuery<WorktreeListing>({
    queryKey: queryKeys.worktrees(),
    queryFn: () => {
      const bridge = desktopBridge()
      if (bridge === null) return EMPTY_LISTING
      return fromMain(bridge.listWorktrees(), 'Could not load worktrees.')
    },
    enabled: options.enabled,
    retry: false,
  })
}

/** Opens the folder picker. Resolves null when the picker is cancelled. */
export function useWorkspaceAddMutation() {
  const queryClient = useQueryClient()
  return useMutation<Workspace | null, Error, void>({
    mutationKey: mutationKeys.addWorkspace(),
    mutationFn: async () =>
      fromMain((await requireBridge()).addWorkspace(), 'Could not add that folder.'),
    onSettled: () => invalidateListsAndFolders(queryClient),
  })
}

/** Forgets a folder. Nothing on disk is touched. */
export function useWorkspaceRemoveMutation() {
  const queryClient = useQueryClient()
  return useMutation<void, Error, string>({
    mutationKey: mutationKeys.removeWorkspace(),
    mutationFn: async (path) =>
      fromMain((await requireBridge()).removeWorkspace(path), 'Could not remove that folder.'),
    onSettled: () => invalidateListsAndFolders(queryClient),
  })
}

export function useWorktreeCreateMutation() {
  const queryClient = useQueryClient()
  return useMutation<Worktree, Error, CreateWorktreeRequest>({
    mutationKey: mutationKeys.createWorktree(),
    mutationFn: async (request) =>
      fromMain((await requireBridge()).createWorktree(request), 'Could not create the worktree.'),
    onSettled: () => invalidateLists(queryClient),
  })
}

/** Removes a worktree Adamant created. Main refuses one with uncommitted changes. */
export function useWorktreeRemoveMutation() {
  const queryClient = useQueryClient()
  return useMutation<void, Error, string>({
    mutationKey: mutationKeys.removeWorktree(),
    mutationFn: async (path) =>
      fromMain((await requireBridge()).removeWorktree(path), 'Could not remove the worktree.'),
    // Settled, not only success: a refusal usually means the list on screen is out of date.
    onSettled: () => invalidateLists(queryClient),
  })
}

/** Shows a folder or worktree in the file manager. Main refuses a path it did not list. */
export function useRevealPath(): (path: string) => void {
  const { mutate } = useMutation<void, Error, string>({
    mutationFn: async (path) =>
      fromMain((await requireBridge()).revealPath(path), 'Could not show that folder.'),
  })
  return mutate
}
