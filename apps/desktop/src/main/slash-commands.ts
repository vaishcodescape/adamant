import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, relative, isAbsolute } from 'node:path'
import { type ProviderId, type SlashCommand } from '@adamant/desktop-contract'
import {
  COMMAND_NAME,
  describeEntry,
  expandSlashCommand,
  parseFrontmatter,
  parseSlashInvocation,
  rootsFor,
  type CommandRoot,
  type SlashCommandEntry,
} from './slash-command-rules.mjs'

/**
 * The `/` menu's catalog: the skills and custom commands the provider's CLI reads, from the
 * project and from the user's own folders, listed per provider. Read on
 * demand and cached briefly; a file is read only up to `MAX_FILE_BYTES`, and a project entry
 * that resolves outside the project (a planted link) is skipped, since picking it would send that
 * file to the model.
 */

const MAX_ENTRIES = 200
const MAX_FILE_BYTES = 64 * 1024
/** Command folders may namespace one level deep: `.claude/commands/git/commit.md` is `git:commit`. */
const MAX_COMMAND_DEPTH = 2
const CACHE_MS = 5_000

const cache = new Map<string, { at: number; entries: Promise<SlashCommandEntry[]> }>()

function baseDir(root: CommandRoot, folder: string | null): string | null {
  switch (root.base) {
    case 'project':
      return folder
    case 'home':
      return homedir()
    case 'claude-config':
      return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
    case 'codex-home':
      return process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  }
}

const inside = (parent: string, child: string): boolean => {
  const path = relative(parent, child)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

/** The start of a regular file, or null; a file that resolves outside `confine` is not read. */
async function readHead(file: string, confine: string | null): Promise<string | null> {
  try {
    const real = await realpath(file)
    if (confine !== null && !inside(await realpath(confine), real)) return null
    const handle = await open(real, 'r')
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) return null
      const buffer = Buffer.alloc(Math.min(stats.size, MAX_FILE_BYTES))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return buffer.toString('utf8', 0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function entriesOf(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).toSorted()
  } catch {
    return []
  }
}

async function skillsIn(root: CommandRoot, dir: string, confine: string | null) {
  const found: SlashCommandEntry[] = []
  for (const name of await entriesOf(dir)) {
    const file = join(dir, name, 'SKILL.md')
    const text = await readHead(file, confine)
    if (text === null) continue
    const frontmatter = parseFrontmatter(text)
    const declared = frontmatter.fields.name?.trim() ?? ''
    const id = (COMMAND_NAME.test(declared) ? declared : name).toLowerCase()
    if (!COMMAND_NAME.test(id)) continue
    found.push({
      name: id,
      description: describeEntry(frontmatter),
      argumentHint: frontmatter.fields['argument-hint']?.trim() || null,
      kind: 'skill',
      source: root.source,
      file,
    })
  }
  return found
}

async function commandsIn(
  root: CommandRoot,
  dir: string,
  confine: string | null,
  prefix: string,
  depth: number,
) {
  const found: SlashCommandEntry[] = []
  for (const name of await entriesOf(dir)) {
    const path = join(dir, name)
    const stats = await lstat(path).catch(() => null)
    if (stats === null) continue
    if (stats.isDirectory() && depth < MAX_COMMAND_DEPTH) {
      found.push(...(await commandsIn(root, path, confine, `${prefix}${name}:`, depth + 1)))
      continue
    }
    if (extname(name).toLowerCase() !== '.md') continue
    const id = `${prefix}${basename(name, extname(name))}`.toLowerCase()
    if (!COMMAND_NAME.test(id)) continue
    const text = await readHead(path, confine)
    if (text === null) continue
    const frontmatter = parseFrontmatter(text)
    found.push({
      name: id,
      description: describeEntry(frontmatter),
      argumentHint: frontmatter.fields['argument-hint']?.trim() || null,
      kind: 'command',
      source: root.source,
      file: path,
    })
  }
  return found
}

async function collect(folder: string | null, provider: ProviderId): Promise<SlashCommandEntry[]> {
  const byName = new Map<string, SlashCommandEntry>()
  for (const root of rootsFor(provider)) {
    const base = baseDir(root, folder)
    if (base === null) continue
    const dir = join(base, root.dir)
    const confine = root.source === 'project' ? base : null
    const found =
      root.kind === 'skill'
        ? await skillsIn(root, dir, confine)
        : await commandsIn(root, dir, confine, '', 1)
    // Roots run project first, so a project's entry keeps its name over a personal one.
    for (const entry of found) if (!byName.has(entry.name)) byName.set(entry.name, entry)
    if (byName.size >= MAX_ENTRIES) break
  }
  return [...byName.values()].slice(0, MAX_ENTRIES)
}

/** The catalog with file paths, for main. Reused for a few seconds: the menu asks per keystroke. */
export function slashCommandEntries(
  folder: string | null,
  provider: ProviderId,
): Promise<SlashCommandEntry[]> {
  const key = `${provider}\n${folder ?? ''}`
  const hit = cache.get(key)
  if (hit !== undefined && Date.now() - hit.at < CACHE_MS) return hit.entries
  const entries = collect(folder, provider).catch(() => [])
  cache.set(key, { at: Date.now(), entries })
  return entries
}

/** The catalog as the renderer sees it: no paths. */
export async function listSlashCommands(
  folder: string | null,
  provider: ProviderId,
): Promise<SlashCommand[]> {
  return (await slashCommandEntries(folder, provider)).map((entry) => ({
    name: entry.name,
    description: entry.description,
    argumentHint: entry.argumentHint,
    kind: entry.kind,
    source: entry.source,
  }))
}

/**
 * A prompt that starts with `/name` for a skill or command in the catalog, written out with that
 * entry's instructions; any other prompt unchanged. An unknown name is left as typed, for a CLI
 * that has a built-in command by that name.
 */
export async function expandPrompt(
  text: string,
  folder: string,
  provider: ProviderId,
): Promise<{ text: string; command: string | null }> {
  const invocation = parseSlashInvocation(text)
  if (invocation === null) return { text, command: null }
  const entry = (await slashCommandEntries(folder, provider)).find(
    (candidate) => candidate.name === invocation.name,
  )
  if (entry === undefined) return { text, command: null }
  const content = await readHead(entry.file, entry.source === 'project' ? folder : null)
  if (content === null) return { text, command: null }
  return {
    text: expandSlashCommand(entry, parseFrontmatter(content).body, invocation.args),
    command: entry.name,
  }
}
