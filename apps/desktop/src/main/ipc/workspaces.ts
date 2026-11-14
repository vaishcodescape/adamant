import { isAbsolute } from 'node:path'
import { BrowserWindow } from 'electron'
import { handle } from './handle'
import { IpcChannel, type CreateWorktreeRequest } from '@adamant/desktop-contract'
import {
  addWorkspace,
  createWorktree,
  listWorkspaces,
  listWorktrees,
  removeWorkspace,
  removeWorktree,
  revealPath,
} from '../workspaces'

const MAX_PATH_LENGTH = 4096
const MAX_REF_LENGTH = 200

// The renderer is untrusted: these only settle the shape. Whether a path or a ref is one main
// will act on is decided in workspaces.ts, against the saved folder list and what git reports.
function pathArgument(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.includes('\0') ||
    !isAbsolute(value)
  ) {
    throw new Error('Invalid path')
  }
  return value
}

function refArgument(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_REF_LENGTH) {
    throw new Error(`Invalid ${what}`)
  }
  return value
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function createWorktreeRequest(value: unknown): CreateWorktreeRequest {
  if (!isObject(value)) throw new Error('Invalid worktree request')
  if (value.checkout !== undefined && value.checkout !== 'new' && value.checkout !== 'existing')
    throw new Error('Invalid worktree request')
  if (value.carryChanges !== undefined && typeof value.carryChanges !== 'boolean')
    throw new Error('Invalid worktree request')
  return {
    workspacePath: pathArgument(value.workspacePath),
    branch: refArgument(value.branch, 'branch name'),
    baseRef: value.baseRef === null ? null : refArgument(value.baseRef, 'base'),
    checkout: value.checkout ?? 'new',
    carryChanges: value.carryChanges === true,
  }
}

export function registerWorkspacesIpc(): void {
  handle(IpcChannel.WorkspacesList, () => listWorkspaces())
  // No argument: the folder comes from the native picker, never from the renderer.
  handle(IpcChannel.WorkspacesAdd, (event) =>
    addWorkspace(BrowserWindow.fromWebContents(event.sender)),
  )
  handle(IpcChannel.WorkspacesRemove, (_event, path: unknown) => {
    removeWorkspace(pathArgument(path))
  })
  handle(IpcChannel.WorktreesList, () => listWorktrees())
  handle(IpcChannel.WorktreesCreate, (_event, request: unknown) =>
    createWorktree(createWorktreeRequest(request)),
  )
  handle(IpcChannel.WorktreesRemove, (_event, path: unknown) => removeWorktree(pathArgument(path)))
  handle(IpcChannel.RevealPath, (_event, path: unknown) => revealPath(pathArgument(path)))
}
