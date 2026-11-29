import { isAbsolute, relative, resolve } from 'node:path'

export type WorkspaceAccess = 'supervised' | 'auto_accept_edits' | 'full_access'
export type WorkspaceDecision = 'allow' | 'deny' | 'ask'

/** A path stays inside the opened folder. `..` and a different root are declined. */
export function pathInsideFolder(folder: string, file: string): boolean {
  if (file.includes('\0')) return false
  const root = resolve(folder)
  const target = resolve(root, file)
  const fromRoot = relative(root, target)
  return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot))
}

/** Push, a pull request, and merge stay declined even with full access. */
export function publishesChange(command: string): boolean {
  return (
    /\bgit\s+push\b/i.test(command) ||
    /\bgit\s+merge\b/i.test(command) ||
    /\bgh\s+pr\b/i.test(command)
  )
}

/**
 * What a file change or command may do in the opened folder.
 * Supervised asks before a file change and declines shell. Auto-accept allows files inside the
 * folder and declines shell. Full access may run commands in the folder except publication.
 */
export function workspaceEditDecision(input: {
  access: WorkspaceAccess
  kind: 'command' | 'file-change'
  folder: string
  cwd: string
  command?: string | undefined
  paths: readonly string[]
}): WorkspaceDecision {
  if (!pathInsideFolder(input.folder, input.cwd || '.')) return 'deny'
  if (input.kind === 'file-change') {
    if (
      input.paths.length === 0 ||
      input.paths.some((file) => !pathInsideFolder(input.folder, file))
    ) {
      return 'deny'
    }
    return input.access === 'supervised' ? 'ask' : 'allow'
  }
  if (input.access !== 'full_access') return 'deny'
  const command = input.command ?? ''
  if (command.trim().length === 0 || publishesChange(command)) return 'deny'
  return 'allow'
}
