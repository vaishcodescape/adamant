/**
 * The rules for Settings ▸ Shell and environment: what a startup argument and an environment
 * variable may be, and how the saved values are read back. Pure, so the page, the settings
 * store and the tests share one definition.
 *
 * What is saved is small and plain on purpose. The shell is the `id` of a shell main detected
 * (never a path typed here), and main resolves it again when a terminal starts.
 */

/** The most startup arguments kept, and the longest one. */
export const SHELL_ARGUMENT_LIMIT = 16
export const SHELL_ARGUMENT_MAX_LENGTH = 256
/** The most extra variables kept, and the longest name and value. */
export const ENVIRONMENT_VARIABLE_LIMIT = 64
export const ENVIRONMENT_NAME_MAX_LENGTH = 128
export const ENVIRONMENT_VALUE_MAX_LENGTH = 4096
// A shell's id can carry the folder it was found in, so it is as long as a path may be.
const SHELL_ID_MAX_LENGTH = 1024

const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
// A NUL cannot be passed to a process at all, and a line break in an argument or a value is
// almost always a paste that was not meant to be one.
// eslint-disable-next-line no-control-regex -- matching them is the point
const UNSAFE_CHARACTER = /[\u0000\r\n]/

export type TerminalEnvironment = Readonly<Record<string, string>>

/** Why this text cannot be a startup argument, or null when it can. */
export function shellArgumentError(argument: string): string | null {
  if (argument.length === 0) return 'Enter an argument.'
  if (argument.length > SHELL_ARGUMENT_MAX_LENGTH) {
    return `An argument can be at most ${SHELL_ARGUMENT_MAX_LENGTH} characters.`
  }
  if (UNSAFE_CHARACTER.test(argument)) return 'An argument cannot contain a line break.'
  return null
}

/**
 * Why this name cannot be added, or null when it can. `otherNames` are the variables already in
 * the table, minus the one being renamed.
 */
export function environmentNameError(
  name: string,
  otherNames: ReadonlyArray<string>,
): string | null {
  if (name.length === 0) return 'Enter a name.'
  if (name.length > ENVIRONMENT_NAME_MAX_LENGTH) {
    return `A name can be at most ${ENVIRONMENT_NAME_MAX_LENGTH} characters.`
  }
  if (!ENVIRONMENT_NAME.test(name)) {
    return 'A name starts with a letter or an underscore, and holds only letters, digits and underscores.'
  }
  if (otherNames.includes(name)) return `${name} is already set.`
  return null
}

/** Why this value cannot be saved, or null when it can. An empty value is a value. */
export function environmentValueError(value: string): string | null {
  if (value.length > ENVIRONMENT_VALUE_MAX_LENGTH) {
    return `A value can be at most ${ENVIRONMENT_VALUE_MAX_LENGTH} characters.`
  }
  if (UNSAFE_CHARACTER.test(value)) return 'A value cannot contain a line break.'
  return null
}

/** Whether a value starts or ends with spaces, which are passed on exactly as written. */
export function hasEdgeWhitespace(value: string): boolean {
  return value.length > 0 && value !== value.trim()
}

/** The table after one variable is set. A rename replaces the old name in place. */
export function withEnvironmentVariable(
  environment: TerminalEnvironment,
  previousName: string | null,
  name: string,
  value: string,
): TerminalEnvironment {
  const target = previousName ?? name
  const next: Array<[string, string]> = []
  let placed = false
  for (const [key, current] of Object.entries(environment)) {
    if (key === target) {
      next.push([name, value])
      placed = true
    } else if (key !== name) {
      next.push([key, current])
    }
  }
  if (!placed) next.push([name, value])
  return Object.fromEntries(next)
}

export function withoutEnvironmentVariable(
  environment: TerminalEnvironment,
  name: string,
): TerminalEnvironment {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => key !== name))
}

/** A saved shell id, read back: a short string, or null for the system default. */
export function readTerminalShell(saved: unknown): string | null {
  return typeof saved === 'string' && saved.length > 0 && saved.length <= SHELL_ID_MAX_LENGTH
    ? saved
    : null
}

/**
 * A list of startup arguments as it is saved: the list itself, or `null` when it is empty. The
 * terminal reads "no arguments given" as "use the shell's defaults", so an empty list and null
 * would start the same shell; saving one of them keeps the page and the terminal in step.
 */
export function savedShellArgs(args: ReadonlyArray<string>): string[] | null {
  return args.length === 0 ? null : [...args]
}

/** Saved startup arguments, read back: well-formed ones up to the cap, or null for the defaults. */
export function readTerminalShellArgs(saved: unknown): string[] | null {
  if (!Array.isArray(saved)) return null
  return savedShellArgs(
    saved
      .filter((entry): entry is string => typeof entry === 'string')
      .filter((entry) => shellArgumentError(entry) === null)
      .slice(0, SHELL_ARGUMENT_LIMIT),
  )
}

/** Saved extra variables, read back: well-formed names with text values, up to the cap. */
export function readTerminalEnv(saved: unknown): TerminalEnvironment {
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {}
  const kept: Array<[string, string]> = []
  for (const [name, value] of Object.entries(saved)) {
    if (kept.length >= ENVIRONMENT_VARIABLE_LIMIT) break
    if (typeof value !== 'string') continue
    if (environmentNameError(name, []) !== null || environmentValueError(value) !== null) continue
    kept.push([name, value])
  }
  return Object.fromEntries(kept)
}
