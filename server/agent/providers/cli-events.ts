import { realpathSync } from 'node:fs'
import { redactText } from '../recorder.ts'

/**
 * What a CLI did while it ran, in one vocabulary for every provider. The CLIs stream their own
 * event formats (Claude Code and Cursor `stream-json`, Codex `--json`); each provider's adapter
 * reads its own into these, so a run shows its steps as they happen, can be resumed by session,
 * and is judged by whether it is still doing anything rather than only by the clock.
 */
export type CliEvent =
  | { readonly kind: 'session'; readonly id: string }
  | {
      readonly kind: 'step'
      /** The tool, named as the app names its own: read_file, edit_file, shell, grep… */
      readonly name: string
      /** The command or path it acted on, redacted and bounded. */
      readonly detail: string | null
      readonly ok: boolean
    }
  | { readonly kind: 'plan'; readonly todos: readonly PlanItem[] }

export interface PlanItem {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

/** What an adapter's reader gets besides the event: the run's own state and how to show a detail. */
export interface EventContext {
  /** A command or path as it should be shown: from the checkout, redacted, one bounded line. */
  detail(value: string | null): string | null
  /** A session event for this id, once; nothing when it is missing or already reported. */
  session(id: unknown): CliEvent[]
  /** Tool calls seen started and not yet finished, by the CLI's own call id. */
  readonly started: Map<string, { name: string; detail: string | null }>
}

/** One provider's event format, read one parsed JSON line at a time. */
export type EventReader = (event: Record<string, unknown>, context: EventContext) => CliEvent[]

const MAX_DETAIL = 160
const MAX_TODOS = 12

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null

/** A CLI's tool name in the app's words, from that CLI's own table; unlisted names keep theirs. */
export function toolName(raw: string, names: Readonly<Record<string, string>>): string {
  const key = raw.toLowerCase()
  return names[key] ?? key.replace(/[^a-z0-9_]+/g, '_')
}

/**
 * The spellings of the checkout a CLI may print: as given, resolved, and with macOS's `/private`
 * in front of `/var` and `/tmp`. Longest first, so a shorter one never cuts into a longer one.
 */
function checkoutPrefixes(cwd: string): string[] {
  const spellings = new Set([cwd])
  try {
    spellings.add(realpathSync(cwd))
  } catch {
    // A checkout that is not on disk (tests) keeps its own spelling.
  }
  for (const spelling of [...spellings]) {
    if (spelling.startsWith('/private/')) spellings.add(spelling.slice('/private'.length))
    else if (spelling.startsWith('/')) spellings.add(`/private${spelling}`)
  }
  return [...spellings].sort((a, b) => b.length - a.length)
}

/** One line of a detail: paths shown from the checkout, commands with their shell wrapper removed. */
function detailOf(value: string | null, prefixes: readonly string[]): string | null {
  if (value === null) return null
  let shown = value
  for (const prefix of prefixes) {
    shown = shown.split(`${prefix}/`).join('')
    if (shown === prefix) shown = '.'
  }
  shown = shown.trim()
  // Codex wraps every command as `/bin/zsh -lc "…"`; the command is what a person wants to see.
  const wrapped = /^\S*\/(?:ba|z)?sh\s+-l?c\s+(["'])([\s\S]*)\1$/.exec(shown)
  if (wrapped?.[2] !== undefined)
    shown = wrapped[1] === '"' ? wrapped[2].replace(/\\(["\\$`])/g, '$1') : wrapped[2]
  const line = shown.replace(/\s+/g, ' ')
  const bounded = line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 1)}…` : line
  return redactText(bounded)
}

export function planOf(
  items: unknown,
  read: (item: Record<string, unknown>) => PlanItem | null,
): PlanItem[] | null {
  if (!Array.isArray(items)) return null
  const todos: PlanItem[] = []
  for (const item of items.slice(0, MAX_TODOS)) {
    const entry = record(item)
    const todo = entry === null ? null : read(entry)
    if (todo !== null) todos.push({ ...todo, content: redactText(todo.content.slice(0, 300)) })
  }
  return todos.length === 0 ? null : todos
}

const STATUSES = new Set(['pending', 'in_progress', 'completed'])
const statusOf = (value: unknown): PlanItem['status'] =>
  typeof value === 'string' && STATUSES.has(value) ? (value as PlanItem['status']) : 'pending'

/** Claude Code's TodoWrite and Cursor's todo tool both take `{content, status}`. */
export const contentTodo = (item: Record<string, unknown>): PlanItem | null => {
  const content = text(item.content)
  return content === null ? null : { content, status: statusOf(item.status) }
}

/** The argument a tool call acts on, whichever CLI's spelling it is in. */
export function argumentOf(input: Record<string, unknown> | null): string | null {
  if (input === null) return null
  return (
    text(input.command) ??
    text(input.file_path) ??
    text(input.path) ??
    text(input.pattern) ??
    text(input.query) ??
    text(input.url) ??
    text(input.description)
  )
}

/**
 * A reader for one run's stdout, fed a line at a time, in the given provider format. It keeps the
 * tool calls it has seen started, so a result can be reported with the call it belongs to. Lines
 * that are not JSON objects are ignored, and so is anything the format does not know: a CLI that
 * adds an event type keeps working, it just shows less.
 */
export function readCliEvents(read: EventReader, cwd: string): (line: string) => CliEvent[] {
  const prefixes = checkoutPrefixes(cwd)
  let current: string | null = null
  const context: EventContext = {
    detail: (value) => detailOf(value, prefixes),
    session: (id) => {
      const value = text(id)
      if (value === null || value === current) return []
      current = value
      return [{ kind: 'session', id: value }]
    },
    started: new Map(),
  }
  return (line) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return []
    }
    const event = record(parsed)
    return event === null ? [] : read(event, context)
  }
}
