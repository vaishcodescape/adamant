/** What a terminal is called when nothing about it is known yet. */
export const DEFAULT_TERMINAL_TITLE = 'Terminal'

/** The facts a name is made from. `TerminalInfo` has them; so does a remembered terminal. */
export interface TerminalTitleSource {
  readonly title: string | null
  readonly cwd: string | null
  readonly process: string | null
  readonly shell: string | null
}

/** The last part of a folder's path: `api` for `/Users/a/code/api`, `C:\` for a drive root. */
export function terminalDirectoryName(cwd: string | null): string | null {
  if (cwd === null || cwd.length === 0) return null
  const trimmed = cwd.replace(/[\\/]+$/, '')
  if (trimmed.length === 0) return '/'
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}${cwd.includes('\\') ? '\\' : '/'}`
  const name = trimmed.split(/[\\/]/).at(-1) ?? ''
  return name.length > 0 ? name : null
}

/**
 * The one definition of a terminal's name, for its row in the panel and its tab alike: the name
 * the user gave it, else its folder and the program in its foreground (`api · vim`). The folder
 * is where the shell is now, so the name follows `cd`; at a prompt the program is the shell.
 */
export function terminalTitle(source: TerminalTitleSource): string {
  const custom = source.title?.trim() ?? ''
  if (custom.length > 0) return custom
  const directory = terminalDirectoryName(source.cwd)
  const program = [source.process, source.shell]
    .map((name) => name?.trim() ?? '')
    .find((name) => name.length > 0)
  if (directory !== null && program !== undefined) return `${directory} · ${program}`
  return directory ?? program ?? DEFAULT_TERMINAL_TITLE
}

/** How a shell ended, as one sentence for the pane that showed it. */
export function terminalExitSummary(exit: {
  readonly exitCode: number | null
  readonly signal: number | null
}): string {
  if (exit.signal !== null) return `The shell was ended by signal ${exit.signal}.`
  return `The shell exited with code ${exit.exitCode ?? 0}.`
}
