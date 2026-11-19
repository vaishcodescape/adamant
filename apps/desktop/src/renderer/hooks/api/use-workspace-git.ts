import { toast } from 'sonner'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  type AdamantApi,
  type GitBranches,
  type GitCommitResult,
  type GitHunkRequest,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'

/**
 * The Changes panel's git writes, and the branch list. Each write reads the folder's status,
 * diffs and branch again when it lands; the folder watcher would see the index change too, but
 * the panel should not wait on it.
 */

const branchesKey = (folder: string) => [...filesQueryKeys.ofFolder(folder), 'branches'] as const

function bridge(): AdamantApi {
  const found = desktopBridge()
  if (found === null) throw new Error('Git is available in the desktop app.')
  return found
}

async function fromMain<T>(call: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await call()
  } catch (err) {
    throw new Error(bridgeMessage(err, fallback), { cause: err })
  }
}

function refreshGit(folder: string): void {
  void queryClient.invalidateQueries({ queryKey: filesQueryKeys.status(folder) })
  void queryClient.invalidateQueries({ queryKey: [...filesQueryKeys.ofFolder(folder), 'diff'] })
  void queryClient.invalidateQueries({ queryKey: filesQueryKeys.folder(folder), exact: true })
  void queryClient.invalidateQueries({ queryKey: branchesKey(folder) })
}

export function useWorkspaceBranches(folder: string, enabled: boolean) {
  return useQuery<GitBranches>({
    queryKey: branchesKey(folder),
    queryFn: () =>
      fromMain(() => bridge().listWorkspaceBranches(folder), 'Could not list branches.'),
    enabled: enabled && desktopBridge() !== null,
    staleTime: 0,
    retry: false,
  })
}

/** Stage or unstage whole files. Errors are shown as a toast; the panel keeps no error state. */
export function useStageFiles(folder: string) {
  return useMutation<void, Error, { paths: string[]; stage: boolean }>({
    mutationFn: ({ paths, stage }) =>
      fromMain(
        () =>
          stage
            ? bridge().stageWorkspacePaths(folder, paths)
            : bridge().unstageWorkspacePaths(folder, paths),
        stage ? 'Could not stage that.' : 'Could not unstage that.',
      ),
    onSettled: () => refreshGit(folder),
    onError: (error) => toast.error(error.message),
  })
}

export function useUndoWorkspaceChanges(folder: string) {
  return useMutation<string, Error, string[]>({
    mutationFn: (paths) =>
      fromMain(() => bridge().undoWorkspaceChanges(folder, paths), 'Could not undo the changes.'),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
    },
    onSuccess: (backup) =>
      toast.success('Changes undone', {
        description: `Saved a recoverable Git stash backup: ${backup}.`,
        duration: 10000,
      }),
    onError: (error) => toast.error(error.message),
  })
}

export function useApplyHunk(folder: string) {
  return useMutation<void, Error, Omit<GitHunkRequest, 'folder'>>({
    mutationFn: (request) =>
      fromMain(
        () => bridge().applyWorkspaceHunk({ ...request, folder }),
        'Could not move that change.',
      ),
    onSettled: () => refreshGit(folder),
    onError: (error) => toast.error(error.message),
  })
}

/** Commits what is staged. The error is the caller's to show beside the message box. */
export function useCommit(folder: string) {
  return useMutation<GitCommitResult, Error, string>({
    mutationFn: (message) =>
      fromMain(() => bridge().commitWorkspace(folder, message), 'Could not make the commit.'),
    onSettled: () => refreshGit(folder),
  })
}

export function useSwitchBranch(folder: string) {
  return useMutation<void, Error, { branch: string; create: boolean }>({
    mutationFn: ({ branch, create }) =>
      fromMain(
        () => bridge().switchWorkspaceBranch(folder, branch, create),
        'Could not switch branch.',
      ),
    onSettled: () => {
      refreshGit(folder)
      // Files differ between branches: every listing and open file is read again.
      void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
    },
  })
}
