import { accessSync, constants, statSync } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PROVIDER_IDS, type ProviderId, type ProviderUsage } from '@adamant/desktop-contract'
import {
  PROVIDER_BINARIES,
  detectProviders,
  isProviderBinary,
  providerSearchDirs,
} from './providers-detect.mjs'
import {
  claudeUsageFromStats,
  codexUsageFromRollout,
  cursorActivityFromRows,
  cursorTokensFromLedger,
  type CodexUsageSnapshot,
  type CursorLineGroup,
  type CursorScoredCommit,
} from './provider-usage.mjs'
import { openRouterKey } from './provider-profiles'
import { checkOpenRouterKey } from '../../../../server/shared/openrouter.ts'
import { app, powerMonitor } from 'electron'
import {
  BATTERY_COOLDOWN_MS,
  COOLDOWN_MS,
  liveLimits,
  type LiveLimits,
  type LiveLimitsProvider,
} from './provider-limits.mjs'

/**
 * The filesystem side of the usage reading. It opens three kinds of file and no others: Codex's
 * session rollouts (`sessions/YYYY/MM/DD/rollout-*.jsonl`), Claude Code's `stats-cache.json`,
 * Cursor's `ai-tracking/ai-code-tracking.db`, read-only and through two aggregate queries
 * that return counts and model names, never code or file names, and the token ledger Adamant's
 * own host writes for its Cursor runs. It never opens a credential
 * file, a keychain item, Cursor's `state.vscdb` or a config, never follows a symlink to get
 * somewhere else, never calls a provider, and never logs what it read.
 */

// The status bar polls, and the popover asks again when it opens; one reading serves them all.
const CACHE_MS = 15_000
/** How long a poll waits for a live read in flight before showing what is cached. */
const LIVE_WAIT_MS = 8_000

const CODEX_TAIL_BYTES = 256 * 1024
const CODEX_MAX_FILES = 5
// A session started days ago can still be the one Codex wrote to last, so the newest files are
// picked by modification time from the latest few days, not by name from the latest one.
const CODEX_MAX_DAY_FOLDERS = 3
const CODEX_MAX_CANDIDATES = 60
const CODEX_MAX_FOLDER_READS = 64
const CLAUDE_STATS_MAX_BYTES = 2 * 1024 * 1024
// The panel shows models over the last month and days over the last two weeks.
const CURSOR_LINES_DAYS = 30
const CURSOR_SCORED_COMMITS = 50
const LEDGER_TAIL_BYTES = 1024 * 1024

const YEAR_FOLDER = /^\d{4}$/
const MONTH_OR_DAY_FOLDER = /^\d{2}$/
const ROLLOUT_FILE = /^rollout-.+\.jsonl$/

const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  openrouter: 'OpenRouter',
}

let cached: { at: number; reading: Promise<ProviderUsage[]> } | null = null

function isExecutable(path: string): boolean {
  return isProviderBinary(
    path,
    process.platform,
    (file) => statSync(file),
    (file) => accessSync(file, constants.X_OK),
  )
}

function withoutReading(
  id: ProviderId,
  state: Exclude<ProviderUsage['state'], 'ready'>,
  reason: string,
): ProviderUsage {
  return {
    id,
    state,
    reason,
    windows: [],
    models: [],
    daily: [],
    activity: null,
    capturedAt: null,
    live: false,
    plan: null,
  }
}

function unreadable(id: ProviderId): string {
  return `The ${PROVIDER_NAMES[id]} usage files could not be read.`
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

interface FileText {
  text: string
  mtimeMs: number
}

interface DatedFile {
  path: string
  mtimeMs: number
}

/**
 * The span of a regular file that `range` picks from its size, as text. Null when the path is
 * not a regular file or `range` declines it.
 */
async function readRegularFile(
  path: string,
  range: (size: number) => { start: number; length: number } | null,
): Promise<FileText | null> {
  // O_NOFOLLOW: a link planted where a state file belongs must not turn this into a read of
  // whatever it points at. Windows has no such flag; it is undefined there and ORs in nothing.
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) return null
    const span = range(stats.size)
    if (span === null) return null
    const buffer = Buffer.alloc(span.length)
    const { bytesRead } = await handle.read(buffer, 0, span.length, span.start)
    // `mtimeMs` carries fractions of a millisecond; the reading's timestamps are whole ones.
    return { text: buffer.toString('utf8', 0, bytesRead), mtimeMs: Math.round(stats.mtimeMs) }
  } finally {
    await handle.close()
  }
}

/** Names of the real sub-folders (or files) of `dir` that match, newest name first. */
async function newestEntries(
  dir: string,
  pattern: RegExp,
  kind: 'folder' | 'file',
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries
    .filter((entry) => (kind === 'folder' ? entry.isDirectory() : entry.isFile()))
    .map((entry) => entry.name)
    .filter((name) => pattern.test(name))
    .sort()
    .reverse()
}

/** Paths of the rollouts in the newest day folders, at most `CODEX_MAX_CANDIDATES` of them. */
async function codexRolloutCandidates(sessionsDir: string): Promise<string[]> {
  const candidates: string[] = []
  let dayFolders = 0
  let folderReads = 0
  const full = () =>
    dayFolders >= CODEX_MAX_DAY_FOLDERS ||
    candidates.length >= CODEX_MAX_CANDIDATES ||
    folderReads >= CODEX_MAX_FOLDER_READS
  for (const year of await newestEntries(sessionsDir, YEAR_FOLDER, 'folder')) {
    const yearDir = join(sessionsDir, year)
    folderReads++
    for (const month of await newestEntries(yearDir, MONTH_OR_DAY_FOLDER, 'folder')) {
      const monthDir = join(yearDir, month)
      folderReads++
      for (const day of await newestEntries(monthDir, MONTH_OR_DAY_FOLDER, 'folder')) {
        const dayDir = join(monthDir, day)
        folderReads++
        const files = await newestEntries(dayDir, ROLLOUT_FILE, 'file')
        if (files.length > 0) dayFolders++
        for (const file of files) {
          if (candidates.length >= CODEX_MAX_CANDIDATES) break
          candidates.push(join(dayDir, file))
        }
        if (full()) return candidates
      }
      if (full()) return candidates
    }
    if (full()) return candidates
  }
  return candidates
}

async function modifiedAt(path: string): Promise<DatedFile | null> {
  try {
    const stats = await lstat(path)
    return stats.isFile() ? { path, mtimeMs: stats.mtimeMs } : null
  } catch {
    return null
  }
}

async function codexSnapshot(path: string): Promise<CodexUsageSnapshot | null> {
  try {
    const file = await readRegularFile(path, (size) => {
      const length = Math.min(size, CODEX_TAIL_BYTES)
      return { start: size - length, length }
    })
    return file === null ? null : codexUsageFromRollout(file.text, file.mtimeMs)
  } catch {
    // A rollout that vanished or cannot be opened is one fewer place to look.
    return null
  }
}

async function codexUsage(env: NodeJS.ProcessEnv, home: string): Promise<ProviderUsage> {
  const codexHome =
    env.CODEX_HOME !== undefined && env.CODEX_HOME.length > 0 ? env.CODEX_HOME : null
  const sessionsDir = join(codexHome ?? join(home, '.codex'), 'sessions')
  const nothingYet = 'Run a Codex session and its limits appear here.'
  let candidates: string[]
  try {
    candidates = await codexRolloutCandidates(sessionsDir)
  } catch (error) {
    return withoutReading(
      'codex',
      'no-data',
      isMissing(error) ? nothingYet : 'The Codex session files could not be read.',
    )
  }
  const dated = (await Promise.all(candidates.map(modifiedAt)))
    .filter((file): file is DatedFile => file !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, CODEX_MAX_FILES)
  const snapshots = await Promise.all(dated.map((file) => codexSnapshot(file.path)))
  let newest: CodexUsageSnapshot | null = null
  for (const snapshot of snapshots) {
    if (snapshot === null) continue
    if (newest === null || snapshot.capturedAt > newest.capturedAt) newest = snapshot
  }
  if (newest === null) return withoutReading('codex', 'no-data', nothingYet)
  return {
    id: 'codex',
    state: 'ready',
    reason: null,
    windows: newest.windows,
    models: [],
    daily: [],
    activity: null,
    capturedAt: newest.capturedAt,
    live: false,
    plan: null,
  }
}

async function claudeUsage(env: NodeJS.ProcessEnv, home: string): Promise<ProviderUsage> {
  const configDir =
    env.CLAUDE_CONFIG_DIR !== undefined && env.CLAUDE_CONFIG_DIR.length > 0
      ? env.CLAUDE_CONFIG_DIR
      : join(home, '.claude')
  const nothingYet = 'Claude Code has not saved usage stats on this computer yet.'
  let oversized = false
  let file: FileText | null
  try {
    file = await readRegularFile(join(configDir, 'stats-cache.json'), (size) => {
      oversized = size > CLAUDE_STATS_MAX_BYTES
      return oversized ? null : { start: 0, length: size }
    })
  } catch (error) {
    return withoutReading(
      'claude',
      'no-data',
      isMissing(error) ? nothingYet : 'The Claude Code usage stats could not be read.',
    )
  }
  if (file === null) {
    return withoutReading(
      'claude',
      'no-data',
      oversized ? 'The Claude Code usage stats file is too large to read.' : nothingYet,
    )
  }
  const reading = claudeUsageFromStats(file.text, new Date())
  if (reading === null) return withoutReading('claude', 'no-data', nothingYet)
  return {
    id: 'claude',
    state: 'ready',
    reason: null,
    windows: [],
    models: reading.models,
    daily: reading.daily,
    activity: null,
    capturedAt: file.mtimeMs,
    live: false,
    plan: null,
  }
}

/** The file the local host writes each CLI run's tokens to; see `USAGE_LEDGER_ENV`. */
export function usageLedgerPath(): string {
  return join(app.getPath('userData'), 'provider-usage.jsonl')
}

/** The ledger's newest megabyte: a month of runs, many times over. Null when there is none. */
async function readLedgerTail(): Promise<string | null> {
  let file: Awaited<ReturnType<typeof open>>
  try {
    const path = usageLedgerPath()
    if (!(await lstat(path)).isFile()) return null
    file = await open(path, 'r')
  } catch {
    return null
  }
  try {
    const { size } = await file.stat()
    const length = Math.min(size, LEDGER_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    await file.read(buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    // A cut first line is not a whole entry.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    await file.close()
  }
}

/**
 * Cursor keeps its token and request counts on its servers, behind the editor's session, out of
 * an API key's reach. What this computer has is the tokens Adamant's own Cursor runs reported,
 * and the editor's log of the lines its agent and Tab wrote, by model, with how much of each
 * commit was AI-written. Either is a reading.
 */
async function cursorUsage(home: string, installed: boolean): Promise<ProviderUsage> {
  const now = new Date()
  const ledger = await readLedgerTail()
  const tokens = ledger === null ? null : cursorTokensFromLedger(ledger, now)
  const lines = await cursorLines(home, now).catch(() => 'unreadable' as const)
  const activity = typeof lines === 'object' && lines !== null ? lines.activity : null
  if (tokens === null && activity === null) {
    if (lines === 'unreadable') return withoutReading('cursor', 'no-data', unreadable('cursor'))
    return installed
      ? withoutReading('cursor', 'no-data', 'Cursor has not run here yet.')
      : withoutReading('cursor', 'not-installed', 'Cursor is not installed on this computer.')
  }
  return {
    id: 'cursor',
    state: 'ready',
    reason: null,
    windows: [],
    models: tokens?.models ?? [],
    daily: tokens?.daily ?? [],
    activity,
    capturedAt: typeof lines === 'object' && lines !== null ? lines.modifiedMs : now.getTime(),
    live: false,
    plan: null,
  }
}

/** The editor's tracked lines, or null when it has none; throws when the database is unreadable. */
async function cursorLines(
  home: string,
  now: Date,
): Promise<{ activity: NonNullable<ProviderUsage['activity']>; modifiedMs: number } | null> {
  const path = join(home, '.cursor', 'ai-tracking', 'ai-code-tracking.db')
  let modifiedMs: number
  try {
    const stats = await lstat(path)
    // A link planted where the database belongs must not turn this into a read of elsewhere.
    if (!stats.isFile()) return null
    modifiedMs = Math.round(stats.mtimeMs)
  } catch (error) {
    if (!isMissing(error)) throw error
    return null
  }
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const since = now.getTime() - CURSOR_LINES_DAYS * 24 * 60 * 60 * 1000
    const groups = db
      .prepare(
        `SELECT date(createdAt / 1000, 'unixepoch', 'localtime') AS day, model, source,
                count(*) AS lines
           FROM ai_code_hashes WHERE createdAt >= ? GROUP BY day, model, source`,
      )
      .all(since) as unknown as CursorLineGroup[]
    const commits = db
      .prepare(
        `SELECT linesAdded, composerLinesAdded, tabLinesAdded
           FROM scored_commits ORDER BY scoredAt DESC LIMIT ?`,
      )
      .all(CURSOR_SCORED_COMMITS) as unknown as CursorScoredCommit[]
    const activity = cursorActivityFromRows(groups, commits, now)
    return activity === null ? null : { activity, modifiedMs }
  } finally {
    db.close()
  }
}

/**
 * The account's live limits in place of the windows the CLI last wrote to disk, which go stale
 * the moment it stops running. Token counts and activity stay the local reading's.
 */
function withLive(local: ProviderUsage, live: LiveLimits | null): ProviderUsage {
  if (live === null) return local
  return {
    ...local,
    state: 'ready',
    reason: null,
    windows: live.windows,
    capturedAt: live.capturedAt,
    live: true,
    plan: live.plan,
  }
}

function isLiveProvider(id: ProviderId): id is LiveLimitsProvider {
  return id === 'claude' || id === 'codex'
}

async function providerUsage(
  id: ProviderId,
  binary: string | null,
  env: NodeJS.ProcessEnv,
  home: string,
  live: { force: boolean; path: string },
): Promise<ProviderUsage> {
  const installed = binary !== null
  if (isLiveProvider(id) && binary !== null) {
    const [local, limits] = await Promise.all([
      localUsage(id, installed, env, home),
      // A manual refresh waits for the answer; a poll takes what is cached after a moment.
      liveLimits(
        id,
        binary,
        env,
        live.path,
        live.force
          ? { force: true }
          : {
              waitMs: LIVE_WAIT_MS,
              cooldownMs: powerMonitor.isOnBatteryPower() ? BATTERY_COOLDOWN_MS : COOLDOWN_MS,
            },
      ).catch(() => null),
    ])
    return withLive(local, limits)
  }
  return localUsage(id, installed, env, home)
}

async function localUsage(
  id: ProviderId,
  installed: boolean,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<ProviderUsage> {
  if (id === 'openrouter') {
    const key = await openRouterKey()
    if (!key)
      return withoutReading(id, 'no-data', 'Add an OpenRouter API key in Settings › Providers.')
    try {
      const info = await checkOpenRouterKey(key)
      const remaining = info.limit_remaining
      const reason =
        '$' +
        info.usage.toFixed(2) +
        ' used' +
        (remaining === null
          ? ' · No key spending limit'
          : ' · $' + remaining.toFixed(2) + ' remaining')
      return {
        ...withoutReading(id, 'no-data', reason),
        state: 'ready',
        live: true,
        capturedAt: Date.now(),
        credits: { used: info.usage, limit: info.limit, remaining },
      }
    } catch {
      return withoutReading(
        id,
        'unavailable',
        'OpenRouter credits could not be read. Check your connection and API key.',
      )
    }
  }
  if (id === 'cursor') {
    // The tracking database is the editor's, so it is read whether or not the CLI is installed.
    try {
      return await cursorUsage(home, installed)
    } catch {
      return withoutReading(id, 'no-data', unreadable(id))
    }
  }
  if (!installed) {
    return withoutReading(
      id,
      'not-installed',
      `Install the ${PROVIDER_BINARIES[id]} CLI to see its usage here.`,
    )
  }
  try {
    return id === 'codex' ? await codexUsage(env, home) : await claudeUsage(env, home)
  } catch {
    return withoutReading(id, 'no-data', unreadable(id))
  }
}

async function collectProviderUsage(force: boolean): Promise<ProviderUsage[]> {
  const home = homedir()
  const dirs = providerSearchDirs(process.env, home, process.platform)
  // Looks for the binaries only; nothing is spawned.
  const detected = detectProviders(PROVIDER_IDS, dirs, process.platform, isExecutable)
  // The CLIs and the runtimes they start live in these, which a Finder-launched PATH leaves out.
  const path = dirs.join(process.platform === 'win32' ? ';' : ':')
  return Promise.all(
    PROVIDER_IDS.map((id) =>
      providerUsage(
        id,
        detected.find((provider) => provider.id === id && provider.installed)?.path ?? null,
        process.env,
        home,
        { force, path },
      ),
    ),
  )
}

/**
 * Each coding-agent CLI's usage, in `PROVIDER_IDS` order: the account's live limits where the
 * CLI can report them, and what it recorded on disk. Always resolves: a file that is missing,
 * unreadable or malformed, or a CLI that cannot answer, is a `no-data` reading, never a rejected
 * call. The answer is reused for `CACHE_MS` unless `force` asks for a new one.
 */
let lastOpenRouterKey: string | null = null
export async function readProviderUsage(
  options: { force?: boolean } = {},
): Promise<ProviderUsage[]> {
  const currentKey = await openRouterKey()
  if (currentKey !== lastOpenRouterKey) {
    cached = null
    lastOpenRouterKey = currentKey
  }
  const now = Date.now()
  const force = options.force === true
  if (!force && cached !== null && now - cached.at < CACHE_MS) return cached.reading
  const reading = collectProviderUsage(force).catch(() =>
    PROVIDER_IDS.map((id) => withoutReading(id, 'no-data', unreadable(id))),
  )
  cached = { at: now, reading }
  return reading
}
