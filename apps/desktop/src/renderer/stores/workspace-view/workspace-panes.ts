// The names a workspace view uses: its rail's panels, its canvas panes, and the key a folder has
// in a route and in the tab strip. Pure and import-free, so node:test loads it as it is.

/** The sidebar panels the rail switches between, in the order it draws them. */
export const WORKSPACE_PANEL_IDS = [
  'agent',
  'terminals',
  'browsers',
  'changes',
  'files',
  'sharing',
] as const
export type WorkspacePanelId = (typeof WORKSPACE_PANEL_IDS)[number]

export function isWorkspacePanelId(value: unknown): value is WorkspacePanelId {
  return WORKSPACE_PANEL_IDS.some((panel) => panel === value)
}

export type WorkspacePaneKind = 'agent' | 'terminal' | 'browser' | 'changes' | 'file'

/**
 * A canvas tab. The agent prompt and the diff are one each; a terminal, a browser tab and a
 * file carry what they show after the colon: an id main issued, or a path inside the folder.
 */
export type WorkspacePaneId =
  'agent' | 'changes' | `terminal:${string}` | `browser:${string}` | `file:${string}`

const MAX_PANE_ID_LENGTH = 4200

export function terminalPaneId(terminalId: string): WorkspacePaneId {
  return `terminal:${terminalId}`
}

export function browserPaneId(tabId: string): WorkspacePaneId {
  return `browser:${tabId}`
}

export function filePaneId(path: string): WorkspacePaneId {
  return `file:${path}`
}

export function workspacePaneKind(pane: WorkspacePaneId): WorkspacePaneKind {
  if (pane === 'agent' || pane === 'changes') return pane
  if (pane.startsWith('terminal:')) return 'terminal'
  if (pane.startsWith('browser:')) return 'browser'
  return 'file'
}

/** What a pane shows: the terminal or browser tab id, or the file's path. Empty for the rest. */
export function workspacePaneTarget(pane: WorkspacePaneId): string {
  const colon = pane.indexOf(':')
  return colon === -1 ? '' : pane.slice(colon + 1)
}

export function isWorkspacePaneId(value: unknown): value is WorkspacePaneId {
  if (typeof value !== 'string' || value.length > MAX_PANE_ID_LENGTH) return false
  if (value === 'agent' || value === 'changes') return true
  for (const prefix of ['terminal:', 'browser:', 'file:']) {
    if (value.startsWith(prefix)) return value.length > prefix.length
  }
  return false
}

/**
 * A pane worth saving. A terminal and a browser tab live in main and end with the app, so a
 * tab for one read back at the next launch would point at nothing.
 */
export function isSavedWorkspacePaneId(value: unknown): value is WorkspacePaneId {
  if (!isWorkspacePaneId(value)) return false
  const kind = workspacePaneKind(value)
  return kind !== 'terminal' && kind !== 'browser'
}

/** The last name of a path, whichever separator it was written with. */
export function pathBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const name = cut === -1 ? trimmed : trimmed.slice(cut + 1)
  return name.length > 0 ? name : path
}

export interface PathCrumb {
  readonly name: string
  /** The directory this crumb opens, from the folder root. */
  readonly path: string
}

/**
 * A file path as the crumbs above it: each parent directory, then the file's own name.
 * `src/a.ts` is the directory `src` and the name `a.ts`. A name with no slash is just the name.
 */
export function pathCrumbs(path: string): {
  readonly directories: ReadonlyArray<PathCrumb>
  readonly name: string
} {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0)
  const name = parts.length === 0 ? path : (parts[parts.length - 1] ?? path)
  const directories: PathCrumb[] = []
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index]
    if (part === undefined) continue
    directories.push({ name: part, path: parts.slice(0, index + 1).join('/') })
  }
  return { directories, name }
}

/** `src/components` as `['src', 'src/components']`, so opening one directory opens its parents. */
export function directoryChain(directory: string): string[] {
  const parts = directory.split(/[\\/]+/).filter((part) => part.length > 0)
  const chain: string[] = []
  for (let index = 0; index < parts.length; index += 1) {
    chain.push(parts.slice(0, index + 1).join('/'))
  }
  return chain
}

/** The directory a file sits in, or null for a file at the folder root. */
export function parentDirectory(path: string): string | null {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0)
  if (parts.length < 2) return null
  parts.pop()
  return parts.join('/')
}

/**
 * The workspace tab that has no folder yet: what the palette opens before any folder is added.
 * It decodes to no path (see the test), so it can never be mistaken for one.
 */
export const EMPTY_WORKSPACE_KEY = 'none'

const MAX_KEY_LENGTH = 6000
const KEY_CHARACTERS = /^[A-Za-z0-9_-]+$/
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/

/**
 * The key a folder has in `/workspaces/<key>` and in the tab strip: its path as URL-safe
 * base64. A raw path in a route would need its slashes escaped and would read as extra route
 * segments wherever one was not; this is one segment of plain characters. It is not a secret
 * and not a permission: main checks the decoded path against its own lists on every call.
 */
export function workspaceKeyOf(path: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(path)) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/**
 * The folder a key names, or null for a key that is not one this app wrote: other characters,
 * bytes that are not text, a path that is not absolute, or a second spelling of the same path.
 */
export function workspacePathFromKey(key: string): string | null {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH || !KEY_CHARACTERS.test(key)) return null
  try {
    const binary = atob(key.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    const path = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (path.includes('\0') || !ABSOLUTE_PATH.test(path)) return null
    return workspaceKeyOf(path) === key ? path : null
  } catch {
    return null
  }
}
