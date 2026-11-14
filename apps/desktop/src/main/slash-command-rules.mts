// Pure rules for slash commands: reading a skill's or command's frontmatter, naming it, and
// turning `/name args` into the prompt the agent receives. No filesystem here, so every rule can
// be tested with plain strings; slash-commands.ts does the reading.

// `import type` only: the tests run this file without a bundler.
import type { ProviderId, SlashCommandKind, SlashCommandSource } from '@adamant/desktop-contract'

/** A skill or command found on disk, with where its instructions are. */
export interface SlashCommandEntry {
  readonly name: string
  readonly description: string
  readonly argumentHint: string | null
  readonly kind: SlashCommandKind
  readonly source: SlashCommandSource
  /** The markdown file with its instructions. Stays in main; the renderer never sees it. */
  readonly file: string
}

/** One folder to look in: what it holds, whose it is, and which providers read it. */
export interface CommandRoot {
  /** Relative to the project folder, or to the home or config folder for a `user` root. */
  readonly dir: string
  readonly kind: SlashCommandKind
  readonly source: SlashCommandSource
  /** Where the folder is: the project, home, or the provider's own config folder. */
  readonly base: 'project' | 'home' | 'claude-config' | 'codex-home'
  /** Null: every provider reads it (the shared `.agents` convention). */
  readonly provider: ProviderId | null
}

/**
 * Where each CLI keeps skills (a folder per skill with a SKILL.md) and custom commands (one
 * markdown file each), per provider. Project roots come first, so a
 * project's skill wins over a personal one with the same name.
 */
export const COMMAND_ROOTS: readonly CommandRoot[] = [
  { dir: '.agents/skills', kind: 'skill', source: 'project', base: 'project', provider: null },
  { dir: '.claude/skills', kind: 'skill', source: 'project', base: 'project', provider: 'claude' },
  {
    dir: '.claude/commands',
    kind: 'command',
    source: 'project',
    base: 'project',
    provider: 'claude',
  },
  { dir: '.codex/skills', kind: 'skill', source: 'project', base: 'project', provider: 'codex' },
  { dir: '.cursor/skills', kind: 'skill', source: 'project', base: 'project', provider: 'cursor' },
  {
    dir: '.cursor/commands',
    kind: 'command',
    source: 'project',
    base: 'project',
    provider: 'cursor',
  },
  { dir: '.agents/skills', kind: 'skill', source: 'user', base: 'home', provider: null },
  { dir: 'skills', kind: 'skill', source: 'user', base: 'claude-config', provider: 'claude' },
  { dir: 'commands', kind: 'command', source: 'user', base: 'claude-config', provider: 'claude' },
  { dir: 'skills', kind: 'skill', source: 'user', base: 'codex-home', provider: 'codex' },
  { dir: 'prompts', kind: 'command', source: 'user', base: 'codex-home', provider: 'codex' },
  { dir: '.cursor/skills', kind: 'skill', source: 'user', base: 'home', provider: 'cursor' },
  { dir: '.cursor/commands', kind: 'command', source: 'user', base: 'home', provider: 'cursor' },
]

export function rootsFor(provider: ProviderId): readonly CommandRoot[] {
  return COMMAND_ROOTS.filter((root) => root.provider === null || root.provider === provider)
}

/** What a command may be called: what a person can type after `/`, and nothing a shell reads. */
export const COMMAND_NAME = /^[a-z0-9][a-z0-9._-]{0,63}(?::[a-z0-9][a-z0-9._-]{0,63})?$/i

export interface Frontmatter {
  readonly fields: Readonly<Record<string, string>>
  /** The markdown after the frontmatter block. */
  readonly body: string
}

/**
 * The `---` block at the top of a SKILL.md or command file, read as flat `key: value` lines (the
 * only shape these files use). Quotes around a value are dropped. A file without one is all body.
 */
export function parseFrontmatter(text: string): Frontmatter {
  // A byte-order mark some editors write would hide the opening `---`.
  const unmarked = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const normalized = unmarked.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized)
  if (match === null) return { fields: {}, body: normalized }
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? '').split('\n')) {
    const field = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (field?.[1] === undefined) continue
    const value = (field[2] ?? '').trim().replace(/^(["'])([\s\S]*)\1$/, '$2')
    fields[field[1].toLowerCase()] = value
  }
  return { fields, body: normalized.slice(match[0].length) }
}

/** The description a picker shows: the frontmatter's, else the first line of prose, bounded. */
export function describeEntry(frontmatter: Frontmatter): string {
  const declared = frontmatter.fields.description?.trim()
  const fallback = frontmatter.body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0)
  const text = declared !== undefined && declared.length > 0 ? declared : (fallback ?? '')
  return text.length > 300 ? `${text.slice(0, 299)}…` : text
}

export interface SlashInvocation {
  readonly name: string
  readonly args: string
}

/** `/name the rest` at the very start of a prompt, or null when the prompt is not a command. */
export function parseSlashInvocation(text: string): SlashInvocation | null {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (match?.[1] === undefined || !COMMAND_NAME.test(match[1])) return null
  return { name: match[1].toLowerCase(), args: (match[2] ?? '').trim() }
}

/** How much of a skill's instructions reach the prompt; the composed task has its own cap. */
export const MAX_INSTRUCTION_CHARS = 9_000

/**
 * The prompt for a picked skill or command, written out by Adamant so it works the same on every
 * provider, headless CLIs and the worker's own loop alike. `$ARGUMENTS` in a command file takes
 * what was typed after the name, as Claude Code's commands expect.
 */
export function expandSlashCommand(
  entry: Pick<SlashCommandEntry, 'name' | 'kind' | 'source'>,
  body: string,
  args: string,
): string {
  const filled = body.includes('$ARGUMENTS') ? body.replaceAll('$ARGUMENTS', args) : body
  const trimmed = filled.trim()
  const instructions =
    trimmed.length > MAX_INSTRUCTION_CHARS
      ? `${trimmed.slice(0, MAX_INSTRUCTION_CHARS)}\n[The rest of the ${entry.kind} was left out for length.]`
      : trimmed
  const whose = entry.source === 'project' ? "this repository's" : "the user's own"
  return [
    `Follow the "${entry.name}" ${entry.kind} from ${whose} ${entry.kind === 'skill' ? 'skills' : 'commands'} for this request.`,
    `<${entry.kind}>\n${instructions}\n</${entry.kind}>`,
    args.length > 0 && !body.includes('$ARGUMENTS')
      ? `Request: ${args}`
      : args.length > 0
        ? ''
        : `Request: apply the ${entry.kind} to this repository as it describes.`,
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')
}
