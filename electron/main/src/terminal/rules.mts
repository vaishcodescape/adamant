/**
 * What a terminal request may ask for. The renderer is untrusted, so each of these takes
 * `unknown` and either returns a value main will act on or throws a sentence that is safe to
 * show. None of them decides which program runs: that is `resolveShell`, from main's own list.
 */

const MAX_PATH_LENGTH = 4096
const MAX_ID_LENGTH = 64
const MAX_ARGS = 32
const MAX_ARG_LENGTH = 1024
const MAX_ENV_ENTRIES = 64
const MAX_ENV_NAME_LENGTH = 128
const MAX_ENV_VALUE_LENGTH = 8192
const MAX_TITLE_LENGTH = 80

export const MAX_TERMINAL_COLS = 500
export const MAX_TERMINAL_ROWS = 300
/** Keystrokes arrive a few bytes at a time; the renderer cuts a large paste into pieces this size. */
export const MAX_WRITE_LENGTH = 65_536

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// The app's own plumbing, which a shell and everything started from it would otherwise inherit:
// Adamant's configuration, the dev server address the dev script injects, and the switches
// that change how a child Electron or Node process starts.
const OWN_PREFIX = 'ADAMANT_'
const OWN_NAMES = [
  'VITE_DEV_SERVER_URL',
  'DEBUG_DEVTOOLS',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_NO_ASAR',
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** C0 controls, DEL and the C1 range become spaces: a name is one line of plain text. */
function withoutControlCharacters(text: string): string {
  let plain = ''
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    plain += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? ' ' : character
  }
  return plain
}

/** A terminal id as main minted it. Anything else cannot name a terminal. */
export function terminalIdArgument(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new Error('Unknown terminal')
  }
  return value
}

const TERMINAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The id a new terminal is asked to take, or null for one of main's choosing. Only the shape
 * main itself mints is accepted, so an id is never more than a name for a terminal.
 */
export function reusedTerminalIdArgument(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || !TERMINAL_ID.test(value)) throw new Error('Unknown terminal')
  return value
}

/** A shell id from the detected list, or null for the login shell. Looked up later, never run. */
export function shellIdArgument(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    throw new Error('Unknown shell')
  }
  return value
}

/** The shape of a requested folder. Whether main will start a shell there is `matchAllowedCwd`. */
export function terminalCwdArgument(
  value: unknown,
  isAbsolute: (path: string) => boolean,
): string | null {
  if (value === null || value === undefined) return null
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.includes('\0') ||
    !isAbsolute(value)
  ) {
    throw new Error('A terminal needs an absolute folder to start in.')
  }
  return value
}

/**
 * The folder main will use: its own copy of the one the request names, or null. An exact match
 * only, so a folder inside an allowed one, or a path that climbs out of one, is not allowed.
 */
export function matchAllowedCwd(requested: string, allowed: readonly string[]): string | null {
  return allowed.find((candidate) => candidate === requested) ?? null
}

/** Startup arguments from Settings, or null for the shell's usual ones. */
export function terminalArgsArgument(value: unknown): string[] | null {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value) || value.length > MAX_ARGS) {
    throw new Error('The shell arguments in Settings are not valid.')
  }
  const args: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > MAX_ARG_LENGTH || entry.includes('\0')) {
      throw new Error('The shell arguments in Settings are not valid.')
    }
    if (entry.length > 0) args.push(entry)
  }
  return args.length > 0 ? args : null
}

/** Extra environment variables from Settings: well-formed names, text values, a bounded count. */
export function terminalEnvArgument(value: unknown): Record<string, string> {
  if (value === null || value === undefined) return {}
  if (!isRecord(value)) throw new Error('The environment variables in Settings are not valid.')
  const entries = Object.entries(value)
  if (entries.length > MAX_ENV_ENTRIES) {
    throw new Error(`Settings can add at most ${MAX_ENV_ENTRIES} environment variables.`)
  }
  const env: Record<string, string> = {}
  for (const [name, entry] of entries) {
    if (name.length > MAX_ENV_NAME_LENGTH || !ENV_NAME.test(name)) {
      throw new Error('An environment variable in Settings has a name a shell cannot use.')
    }
    if (typeof entry !== 'string' || entry.length > MAX_ENV_VALUE_LENGTH || entry.includes('\0')) {
      throw new Error(`The value of ${name} in Settings is not valid.`)
    }
    env[name] = entry
  }
  return env
}

export interface TerminalSize {
  cols: number
  rows: number
}

/** A grid a PTY can take, or null for anything that is not two whole numbers in range. */
export function terminalSizeArgument(cols: unknown, rows: unknown): TerminalSize | null {
  if (
    typeof cols !== 'number' ||
    typeof rows !== 'number' ||
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 2 ||
    rows < 1 ||
    cols > MAX_TERMINAL_COLS ||
    rows > MAX_TERMINAL_ROWS
  ) {
    return null
  }
  return { cols, rows }
}

/** A name for a terminal: one line of plain text, or null to go back to the automatic name. */
export function terminalTitleArgument(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('A terminal name has to be text.')
  const title = withoutControlCharacters(value).trim().slice(0, MAX_TITLE_LENGTH).trim()
  return title.length > 0 ? title : null
}

/** Input for the shell, or null for anything that is not a bounded string. */
export function terminalWriteArgument(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_WRITE_LENGTH) {
    return null
  }
  return value
}

export interface TerminalEnvironmentInput {
  /** The environment the app itself was started with. */
  base: Record<string, string | undefined>
  /** The variables Settings adds, already checked by `terminalEnvArgument`. */
  extra: Record<string, string>
  platform: string
  /** The app's locale, e.g. `en-US`, used only when the environment names none. */
  locale: string | null
  appVersion: string
}

function isOwnVariable(name: string, platform: string): boolean {
  // Windows treats names without regard to case.
  const key = platform === 'win32' ? name.toUpperCase() : name
  return key.startsWith(OWN_PREFIX) || OWN_NAMES.includes(key)
}

/**
 * The environment a shell starts with: the user's own, minus the app's plumbing, plus what
 * Settings adds. Settings is applied last and is not filtered, so a variable the user sets
 * there on purpose reaches the shell even if it is named like one of the app's.
 */
export function terminalEnvironment(input: TerminalEnvironmentInput): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.base)) {
    if (value === undefined || isOwnVariable(name, input.platform)) continue
    env[name] = value
  }

  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Adamant'
  env.TERM_PROGRAM_VERSION = input.appVersion
  // An app opened from the Dock or a launcher has no locale, and a shell without one prints
  // anything outside ASCII as escapes.
  const hasLocale = [env.LC_ALL, env.LC_CTYPE, env.LANG].some(
    (value) => value !== undefined && value.length > 0,
  )
  if (input.platform !== 'win32' && !hasLocale) {
    const locale = /^[A-Za-z]{2,3}-[A-Za-z]{2}$/.test(input.locale ?? '')
      ? (input.locale ?? '').replace('-', '_')
      : 'en_US'
    env.LANG = `${locale}.UTF-8`
  }

  for (const [name, value] of Object.entries(input.extra)) env[name] = value
  return env
}
