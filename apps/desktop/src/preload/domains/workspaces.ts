import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type Workspace,
  type Worktree,
  type WorktreeListing,
} from '@adamant/desktop-contract'

export const workspacesApi: Pick<
  AdamantApi,
  | 'listWorkspaces'
  | 'addWorkspace'
  | 'removeWorkspace'
  | 'listWorktrees'
  | 'createWorktree'
  | 'removeWorktree'
  | 'revealPath'
> = {
  listWorkspaces: () => ipcRenderer.invoke(IpcChannel.WorkspacesList) as Promise<Workspace[]>,
  addWorkspace: () => ipcRenderer.invoke(IpcChannel.WorkspacesAdd) as Promise<Workspace | null>,
  removeWorkspace: (path) => ipcRenderer.invoke(IpcChannel.WorkspacesRemove, path) as Promise<void>,
  listWorktrees: () => ipcRenderer.invoke(IpcChannel.WorktreesList) as Promise<WorktreeListing>,
  createWorktree: (request) =>
    ipcRenderer.invoke(IpcChannel.WorktreesCreate, {
      workspacePath: request.workspacePath,
      branch: request.branch,
      baseRef: request.baseRef,
      ...(request.checkout === undefined ? {} : { checkout: request.checkout }),
      ...(request.carryChanges === undefined ? {} : { carryChanges: request.carryChanges }),
    }) as Promise<Worktree>,
  removeWorktree: (path) => ipcRenderer.invoke(IpcChannel.WorktreesRemove, path) as Promise<void>,
  revealPath: (path) => ipcRenderer.invoke(IpcChannel.RevealPath, path) as Promise<void>,
}
