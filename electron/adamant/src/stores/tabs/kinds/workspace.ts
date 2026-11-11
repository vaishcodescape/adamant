import { FolderGit2 } from 'lucide-react'
import { type HeaderTab } from '@/stores/tabs/types'
import {
  EMPTY_WORKSPACE_KEY,
  pathBaseName,
  workspacePathFromKey,
} from '@/stores/workspace-view/workspace-panes'

const WORKSPACE_PREFIX = '/workspaces/'

export function workspacePathname(workspaceKey: string): string {
  return `${WORKSPACE_PREFIX}${encodeURIComponent(workspaceKey)}`
}

/**
 * A workspace tab: one local folder or worktree, keyed by `workspaceKeyOf(path)`. Its title is
 * the folder's name, read from the key itself, so the tab needs no list to be drawn; whether
 * the folder is one main will open is asked when the surface mounts.
 */
export function workspaceHeaderTab(
  workspaceKey: string,
): Extract<HeaderTab, { kind: 'workspace' }> {
  const path = workspacePathFromKey(workspaceKey)
  return {
    kind: 'workspace',
    id: workspaceKey,
    workspaceKey,
    route: workspacePathname(workspaceKey),
    name: path === null ? 'Workspace' : pathBaseName(path),
    icon: FolderGit2,
    canClose: true,
    canDuplicate: false,
    canOpenInNewWindow: false,
  }
}

export function isWorkspacePath(pathname: string): boolean {
  return pathname.startsWith(WORKSPACE_PREFIX)
}

/** The key in a `/workspaces/<key>` pathname, when it is one this app writes. */
export function workspaceKeyFromPath(pathname: string): string | null {
  if (!isWorkspacePath(pathname)) return null
  let key: string
  try {
    key = decodeURIComponent(pathname.slice(WORKSPACE_PREFIX.length).split('/')[0] ?? '')
  } catch {
    return null
  }
  return key === EMPTY_WORKSPACE_KEY || workspacePathFromKey(key) !== null ? key : null
}
