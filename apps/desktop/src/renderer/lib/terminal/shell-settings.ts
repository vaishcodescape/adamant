/** How Settings wants a terminal's shell started, in the shape a create request takes. */
export interface TerminalShellSettings {
  /** An id from the detected shells, or null for the login shell. */
  readonly shellId: string | null
  /** Null for the shell's usual arguments. */
  readonly args: string[] | null
  readonly env: Record<string, string>
}

// Values a settings page may store to mean "the login shell". No detected shell has these ids.
const DEFAULT_SHELL_VALUES = ['default', 'system', 'system-default', 'login', 'auto']

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isText = (value: unknown): value is string => typeof value === 'string'

function shellIdFrom(value: unknown): string | null {
  if (!isText(value)) return null
  const id = value.trim()
  return id.length === 0 || DEFAULT_SHELL_VALUES.includes(id) ? null : id
}

/** Splits a line of arguments on spaces, keeping a quoted run together: `-c "echo hi"`. */
export function splitArguments(text: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: string | null = null
  let started = false
  for (const character of text) {
    if (quote !== null) {
      if (character === quote) quote = null
      else current += character
    } else if (character === '"' || character === "'") {
      quote = character
      started = true
    } else if (/\s/.test(character)) {
      if (started || current.length > 0) args.push(current)
      current = ''
      started = false
    } else {
      current += character
    }
  }
  if (started || current.length > 0) args.push(current)
  return args
}

function argsFrom(value: unknown, shellId: string | null): string[] | null {
  // A page that keeps arguments per shell stores them keyed by the shell's id.
  const own = isRecord(value) ? (value[shellId ?? 'default'] ?? value.default) : value
  const list = Array.isArray(own) ? own.filter(isText) : isText(own) ? splitArguments(own) : []
  const args = list.filter((arg) => arg.length > 0)
  return args.length > 0 ? args : null
}

function envEntry(row: unknown): [string, string] | null {
  if (Array.isArray(row)) {
    const [name, value] = row as unknown[]
    return isText(name) && isText(value) ? [name, value] : null
  }
  if (!isRecord(row) || row.enabled === false) return null
  const name = row.key ?? row.name
  return isText(name) && isText(row.value) ? [name, row.value] : null
}

function envFrom(value: unknown): Record<string, string> {
  let entries: Array<[string, string] | null> = []
  if (Array.isArray(value)) {
    entries = value.map(envEntry)
  } else if (isRecord(value)) {
    entries = Object.entries(value).map(([name, entry]) => (isText(entry) ? [name, entry] : null))
  } else if (isText(value)) {
    entries = value.split('\n').map((line) => {
      const cut = line.indexOf('=')
      return cut > 0 ? [line.slice(0, cut), line.slice(cut + 1)] : null
    })
  }
  const env: Record<string, string> = {}
  for (const entry of entries) {
    if (entry === null) continue
    // A row still being filled in has no name yet. A name that is wrong is left for main to
    // refuse, so the person finds out instead of the variable going quietly missing.
    const name = entry[0].trim()
    if (name.length > 0) env[name] = entry[1]
  }
  return env
}

/**
 * Reads the shell settings off the settings store without depending on their exact shape: the
 * page that owns them may keep arguments as a list or a line of text, and variables as a
 * table, a map or `NAME=value` lines. Anything missing or unreadable means the default.
 */
export function terminalShellSettings(settings: object): TerminalShellSettings {
  const fields: Record<string, unknown> = { ...settings }
  const shellId = shellIdFrom(fields.terminalShell)
  return {
    shellId,
    args: argsFrom(fields.terminalShellArgs, shellId),
    env: envFrom(fields.terminalEnv),
  }
}
