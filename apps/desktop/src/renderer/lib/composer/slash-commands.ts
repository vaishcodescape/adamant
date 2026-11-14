import { type AgentMode, type SlashCommand } from '@adamant/desktop-contract'
import { resortByNameTier, searchFuzzyMatches } from '@/lib/composer/fuzzy-ranking'

/**
 * One row of the `/` menu: a skill or command from the CLIs' folders, which goes to the agent as
 * `/name …` and is written out by main, or one Adamant handles itself before sending.
 */
export type SlashMenuItem =
  | (SlashCommand & { readonly origin: 'catalog' })
  | {
      readonly origin: 'local'
      readonly name: string
      readonly description: string
      readonly argumentHint: string | null
      readonly mode: AgentMode
    }

/**
 * Adamant's own commands: each switches the composer's agent mode and is taken out of the text,
 * handled here before anything is sent. Listed first, and a catalog entry with the same name
 * is hidden, because this is the one the composer will honour.
 */
export const LOCAL_SLASH_COMMANDS: readonly SlashMenuItem[] = [
  {
    origin: 'local',
    name: 'plan',
    description: 'Plan first: the agent investigates and proposes steps, with no edits.',
    argumentHint: null,
    mode: 'plan',
  },
  {
    origin: 'local',
    name: 'debug',
    description: 'Reproduce a bug, find its cause with evidence and make the smallest fix.',
    argumentHint: null,
    mode: 'debug',
  },
  {
    origin: 'local',
    name: 'split',
    description: 'Split the request into parallel tasks to confirm before they run.',
    argumentHint: null,
    mode: 'multi-task',
  },
  {
    origin: 'local',
    name: 'agent',
    description: 'Back to making the change directly.',
    argumentHint: null,
    mode: 'agent',
  },
]

/**
 * What is being completed: the text after a `/` that opens the message, up to the caret, or null
 * when the menu should be closed. A command is only ever the first word of a prompt.
 */
export function slashQuery(value: string, caret: number): string | null {
  const before = value.slice(0, caret)
  const match = /^\s*\/([^\s/]*)$/.exec(before)
  return match === null ? null : (match[1] ?? '')
}

/** Local commands first, then the catalog alphabetically, without a name twice. */
export function slashMenuItems(catalog: readonly SlashCommand[]): SlashMenuItem[] {
  const taken = new Set(LOCAL_SLASH_COMMANDS.map((item) => item.name))
  const fromCatalog = catalog
    .filter((command) => !taken.has(command.name.toLowerCase()))
    .toSorted((left, right) =>
      left.name.localeCompare(right.name, undefined, { sensitivity: 'base', numeric: true }),
    )
    .map((command): SlashMenuItem => ({ ...command, origin: 'catalog' }))
  return [...LOCAL_SLASH_COMMANDS, ...fromCatalog]
}

const MAX_SHOWN = 50

/**
 * The menu for a typed query: one fuzzy pass weighted to the name, then
 * literal name hits (prefix, then substring) ahead of the rest, so `/re` puts `review` first.
 */
export function rankSlashItems(items: readonly SlashMenuItem[], query: string): SlashMenuItem[] {
  const trimmed = query.trim()
  if (trimmed.length === 0) return items.slice(0, MAX_SHOWN)
  const matches = searchFuzzyMatches(
    items,
    trimmed,
    [
      { name: 'name', weight: 2 },
      { name: 'description', weight: 1 },
      { name: 'argumentHint', weight: 0.5 },
    ],
    { adjustScore: null, compareTies: null },
  )
  return resortByNameTier(matches, trimmed, (item) => item.name)
    .map((match) => match.item)
    .slice(0, MAX_SHOWN)
}

/**
 * The text after a pick. A catalog entry replaces the typed `/query` with `/name ` and keeps
 * whatever followed; a local command is removed, since it has already done its work.
 */
export function applySlashItem(
  value: string,
  caret: number,
  item: SlashMenuItem,
): { value: string; caret: number } {
  const start = value.indexOf('/')
  const rest = value.slice(caret).replace(/^\S*/, '').replace(/^\s+/, '')
  if (item.origin === 'local') return { value: rest, caret: 0 }
  const inserted = `/${item.name} `
  return { value: `${value.slice(0, start)}${inserted}${rest}`, caret: start + inserted.length }
}

/** A skill or command at the head of a prompt, and the request typed after it. */
export interface AttachedCommand {
  readonly command: SlashCommand
  readonly rest: string
}

const findCommand = (catalog: readonly SlashCommand[], name: string | undefined) =>
  name === undefined ? undefined : catalog.find((entry) => entry.name === name.toLowerCase())

/**
 * The skill a draft starts with, once its name is finished: `/name ` and a space, as a pick from
 * the menu leaves it or as typing it out does. Until the space, `/name` is still being typed and
 * the menu is what shows. Only names the catalog knows become a chip.
 */
export function attachedCommand(
  value: string,
  catalog: readonly SlashCommand[],
): AttachedCommand | null {
  const match = /^\/([^\s]+) ([\s\S]*)$/.exec(value)
  const command = findCommand(catalog, match?.[1])
  return command === undefined ? null : { command, rest: match?.[2] ?? '' }
}

/** The same for a prompt already sent or queued, which was trimmed and may be the name alone. */
export function commandInPrompt(
  text: string,
  catalog: readonly SlashCommand[],
): AttachedCommand | null {
  const match = /^\s*\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text)
  const command = findCommand(catalog, match?.[1])
  return command === undefined ? null : { command, rest: (match?.[2] ?? '').trim() }
}

/** The draft with its chip: the name, then the request, kept as one string so sending is unchanged. */
export function withCommand(command: SlashCommand, rest: string): string {
  return `/${command.name} ${rest}`
}
