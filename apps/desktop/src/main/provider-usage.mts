// `import type` only: the tests run this file without a bundler (see validate.mts).
import type {
  ProviderActivity,
  ProviderDailyUsage,
  ProviderModelActivity,
  ProviderModelUsage,
  ProviderUsageWindow,
} from '@adamant/desktop-contract'

/**
 * The parsers behind the usage reading: text the CLIs wrote in, numbers out. Both inputs are
 * files on the user's disk that anything may have written, so a malformed line or field is
 * skipped and nothing here throws.
 */

/** How many days of history a reading carries. */
export const USAGE_DAILY_DAYS = 14

/** One Codex limit snapshot: its windows, and when Codex wrote it (epoch milliseconds). */
export interface CodexUsageSnapshot {
  windows: ProviderUsageWindow[]
  capturedAt: number
}

/** What Claude Code's stats cache says: per-model totals and the latest days it counted. */
export interface ClaudeUsageReading {
  models: ProviderModelUsage[]
  daily: ProviderDailyUsage[]
}

const MINUTES_PER_HOUR = 60
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR
const DAY_MS = MINUTES_PER_DAY * 60_000

// A snapshot sits at `payload.rate_limits` today; older rollouts nested it a level or two
// further in. Deep enough for those, shallow enough that it never walks a conversation.
const RATE_LIMITS_MAX_DEPTH = 3

// Codex also reports limits it meters separately (a named model's, a credit pool's) under
// their own `limit_id`. Their percentages are not the account's 5h and weekly windows, so only
// the account's own snapshot is read.
const CODEX_ACCOUNT_LIMIT_ID = 'codex'

const CODEX_WINDOW_KEYS = ['primary', 'secondary'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A count: finite and not negative, else zero. */
function count(value: unknown): number {
  const number = finiteNumber(value)
  return number !== null && number > 0 ? number : 0
}

/** `5h limit`, `Weekly limit`, `3d limit`: a limit window named by how long it runs. */
export function usageWindowLabel(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) return 'Usage limit'
  if (minutes === 7 * MINUTES_PER_DAY) return 'Weekly limit'
  if (minutes % MINUTES_PER_DAY === 0) return `${minutes / MINUTES_PER_DAY}d limit`
  if (minutes < MINUTES_PER_HOUR) return `${Math.round(minutes)}m limit`
  return `${Math.round((minutes / MINUTES_PER_HOUR) * 10) / 10}h limit`
}

function findRateLimits(
  value: Record<string, unknown>,
  depth: number,
): Record<string, unknown> | null {
  if (isRecord(value.rate_limits)) return value.rate_limits
  if (depth >= RATE_LIMITS_MAX_DEPTH) return null
  for (const child of Object.values(value)) {
    // Arrays are where a rollout keeps message content; a snapshot is never inside one.
    if (!isRecord(child)) continue
    const found = findRateLimits(child, depth + 1)
    if (found !== null) return found
  }
  return null
}

function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function codexWindow(key: string, value: unknown, capturedAt: number): ProviderUsageWindow | null {
  if (!isRecord(value)) return null
  const usedPercent = finiteNumber(value.used_percent)
  if (usedPercent === null) return null
  const minutes = finiteNumber(value.window_minutes)
  const durationMinutes = minutes !== null && minutes > 0 ? minutes : null
  // `resets_at` is epoch seconds. Older rollouts say how long is left instead, counted from
  // the moment the line was written.
  const resetsAtSeconds = finiteNumber(value.resets_at)
  const resetsInSeconds = finiteNumber(value.resets_in_seconds)
  let resetsAt: number | null = null
  if (resetsAtSeconds !== null && resetsAtSeconds > 0) resetsAt = resetsAtSeconds * 1000
  else if (resetsInSeconds !== null && resetsInSeconds >= 0) {
    resetsAt = capturedAt + resetsInSeconds * 1000
  }
  return {
    key,
    label: usageWindowLabel(durationMinutes),
    usedPercent: Math.max(0, usedPercent),
    resetsAt,
    durationMinutes,
  }
}

/**
 * The newest limit snapshot in the tail of one Codex rollout, or null when it holds none.
 *
 * A rollout is the user's conversation, so this decodes as little of it as it can: only a line
 * that names `rate_limits` is parsed, and only the snapshot's numbers leave. The first line of
 * a tail is usually cut mid-way; it fails to parse and is skipped like any other bad line.
 */
export function codexUsageFromRollout(
  tail: string,
  fileMtimeMs: number,
): CodexUsageSnapshot | null {
  const lines = tail.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]
    if (line === undefined || !line.includes('"rate_limits"')) continue
    const record = parseRecord(line)
    if (record === null) continue
    const limits = findRateLimits(record, 0)
    if (limits === null) continue
    const limitId = limits.limit_id
    if (limitId !== undefined && limitId !== null && limitId !== CODEX_ACCOUNT_LIMIT_ID) continue
    const capturedAt = timestampMs(record.timestamp) ?? fileMtimeMs
    const windows = CODEX_WINDOW_KEYS.flatMap((key) => {
      const window = codexWindow(key, limits[key], capturedAt)
      return window === null ? [] : [window]
    })
    // A snapshot with both windows null says nothing; an older line may still hold a reading.
    if (windows.length > 0) return { windows, capturedAt }
  }
  return null
}

function modelTotal(model: ProviderModelUsage): number {
  return model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheWriteTokens
}

function claudeModels(modelUsage: unknown): ProviderModelUsage[] {
  if (!isRecord(modelUsage)) return []
  const models: ProviderModelUsage[] = []
  for (const [model, usage] of Object.entries(modelUsage)) {
    if (!isRecord(usage)) continue
    const entry: ProviderModelUsage = {
      model,
      inputTokens: count(usage.inputTokens),
      outputTokens: count(usage.outputTokens),
      cacheReadTokens: count(usage.cacheReadInputTokens),
      cacheWriteTokens: count(usage.cacheCreationInputTokens),
    }
    if (modelTotal(entry) > 0) models.push(entry)
  }
  return models.sort(
    (a, b) => modelTotal(b) - modelTotal(a) || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
  )
}

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** A `YYYY-MM-DD` day as UTC midnight, so stepping a day never crosses a clock change. */
function dayMs(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = DAY_PATTERN.exec(value)
  if (match === null) return null
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  // `2026-02-31` parses to March; a day that does not print back as itself is not a day.
  return Number.isFinite(ms) && dayString(ms) === value ? ms : null
}

function dayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function localDayMs(now: Date): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
}

function claudeDaily(stats: Record<string, unknown>, now: Date): ProviderDailyUsage[] {
  const tokens = new Map<number, number>()
  if (Array.isArray(stats.dailyModelTokens)) {
    for (const entry of stats.dailyModelTokens) {
      if (!isRecord(entry)) continue
      const day = dayMs(entry.date)
      if (day === null || !isRecord(entry.tokensByModel)) continue
      let total = 0
      for (const value of Object.values(entry.tokensByModel)) total += count(value)
      tokens.set(day, (tokens.get(day) ?? 0) + total)
    }
  }
  const hasActivity = Array.isArray(stats.dailyActivity)
  const activity = new Map<number, { messages: number; sessions: number }>()
  if (Array.isArray(stats.dailyActivity)) {
    for (const entry of stats.dailyActivity) {
      if (!isRecord(entry)) continue
      const day = dayMs(entry.date)
      if (day === null) continue
      activity.set(day, {
        messages: count(entry.messageCount),
        sessions: count(entry.sessionCount),
      })
    }
  }
  if (tokens.size === 0 && activity.size === 0) return []

  // The cache covers whole days up to `lastComputedDate`, which trails today by however long
  // ago Claude Code last recounted. The window ends on the last day it counted rather than on
  // today, so a cache a week old reads as that week and not as fourteen empty days.
  const today = localDayMs(now)
  const counted = [...tokens.keys(), ...activity.keys(), dayMs(stats.lastComputedDate) ?? 0]
  const end = Math.min(today, Math.max(...counted))
  const daily: ProviderDailyUsage[] = []
  for (let offset = USAGE_DAILY_DAYS - 1; offset >= 0; offset--) {
    const day = end - offset * DAY_MS
    const seen = activity.get(day)
    daily.push({
      date: dayString(day),
      tokens: tokens.get(day) ?? 0,
      // Claude Code lists only the days it was used, so a missing day is a zero. Without the
      // list at all, the counts are unknown rather than zero.
      messages: hasActivity ? (seen?.messages ?? 0) : null,
      sessions: hasActivity ? (seen?.sessions ?? 0) : null,
    })
  }
  return daily
}

/**
 * Claude Code's `stats-cache.json` as a reading, or null when it holds nothing to show. Models
 * come largest first; `daily` is always `USAGE_DAILY_DAYS` entries, oldest first, ending on the
 * last day Claude Code counted (never later than today), with unused days as zeros.
 */
export function claudeUsageFromStats(json: string, now: Date): ClaudeUsageReading | null {
  const stats = parseRecord(json)
  if (stats === null) return null
  const models = claudeModels(stats.modelUsage)
  const daily = claudeDaily(stats, now)
  if (models.length === 0 && daily.length === 0) return null
  return { models, daily }
}

/** One group of Cursor's tracked lines: a day, the model and where the lines came from. */
export interface CursorLineGroup {
  day: unknown
  model: unknown
  source: unknown
  lines: unknown
}

/** One commit Cursor scored: lines added in all, and the share its agent and Tab wrote. */
export interface CursorScoredCommit {
  linesAdded: unknown
  composerLinesAdded: unknown
  tabLinesAdded: unknown
}

// Cursor tracks its agent's lines as `composer` and completions as `tab`; `human` lines are the
// person's own and are not AI usage.
const CURSOR_AI_SOURCES = new Set(['composer', 'tab'])

function cursorModelName(model: unknown, source: unknown): string {
  if (typeof model === 'string' && model.length > 0) return model
  return source === 'tab' ? 'Tab' : 'Agent'
}

/**
 * Cursor's tracked lines as a reading, or null when it holds no AI lines. The input is what two
 * aggregate queries over `ai-code-tracking.db` return, so it is small, but it is still a file
 * anything may have written: a row that does not hold a day, a source and a count is skipped.
 * `daily` is always `USAGE_DAILY_DAYS` entries ending today, oldest first.
 */
export function cursorActivityFromRows(
  groups: readonly CursorLineGroup[],
  commits: readonly CursorScoredCommit[],
  now: Date,
): ProviderActivity | null {
  const byModel = new Map<string, number>()
  const byDay = new Map<number, number>()
  for (const group of groups) {
    if (typeof group.source !== 'string' || !CURSOR_AI_SOURCES.has(group.source)) continue
    const lines = count(group.lines)
    const day = dayMs(group.day)
    if (lines === 0 || day === null) continue
    const model = cursorModelName(group.model, group.source)
    byModel.set(model, (byModel.get(model) ?? 0) + lines)
    byDay.set(day, (byDay.get(day) ?? 0) + lines)
  }
  if (byModel.size === 0) return null
  const models: ProviderModelActivity[] = [...byModel.entries()]
    .map(([model, lines]) => ({ model, lines }))
    .sort((a, b) => b.lines - a.lines || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0))
  const today = localDayMs(now)
  const daily = Array.from({ length: USAGE_DAILY_DAYS }, (_, index) => {
    const day = today - (USAGE_DAILY_DAYS - 1 - index) * DAY_MS
    return { date: dayString(day), lines: byDay.get(day) ?? 0 }
  })
  let added = 0
  let written = 0
  let scored = 0
  for (const commit of commits) {
    const total = count(commit.linesAdded)
    if (total === 0) continue
    // A commit's AI lines can never be more than its lines; a row that says so is clamped.
    written += Math.min(total, count(commit.composerLinesAdded) + count(commit.tabLinesAdded))
    added += total
    scored++
  }
  const commitShare =
    scored === 0 ? null : { percent: Math.round((written / added) * 1000) / 10, commits: scored }
  return { models, daily, commitShare }
}

// Live limits: what the CLIs' own usage commands answer (see provider-limits.mts).

const SESSION_MINUTES = 5 * 60
const WEEK_MINUTES = 7 * 24 * 60
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const recordOf = (value: unknown): Record<string, unknown> | null =>
  isRecord(value) ? value : null

/** `plus` → `Plus`, `max_20x` → `Max 20x`. */
export function planName(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  return raw
    .trim()
    .split(/[_\s]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds; null for an unknown zone. */
function zoneOffsetMs(at: number, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(new Date(at))
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
    const wall = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    )
    return Number.isFinite(wall) ? wall - Math.floor(at / 1000) * 1000 : null
  } catch {
    return null
  }
}

/** A wall-clock time in `timeZone` as epoch milliseconds. */
function zonedEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number | null {
  const wall = Date.UTC(year, month, day, hour, minute)
  let guess = wall
  // Twice, so a guess on the other side of a DST change settles.
  for (let pass = 0; pass < 2; pass++) {
    const offset = zoneOffsetMs(guess, timeZone)
    if (offset === null) return null
    guess = wall - offset
  }
  return guess
}

const RESET =
  /^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?$/i

/**
 * When a `/usage` window resets, from text such as `Nov 13 at 5:09am (Asia/Calcutta)` or
 * `5:09am (Asia/Calcutta)`. A date without a year is the next one that is not long past; a time
 * without a date is the next time it comes round. Null when the text has another shape.
 */
export function parseResetText(text: string, now: number, localZone: string): number | null {
  const match = RESET.exec(text.trim())
  if (match === null) return null
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem, zoneText] = match
  const zone = zoneText?.trim() || localZone
  let hour = Number(hourText) % 12
  if (meridiem?.toLowerCase() === 'pm') hour += 12
  const minute = minuteText === undefined ? 0 : Number(minuteText)
  const today = new Date(now + (zoneOffsetMs(now, zone) ?? 0))
  if (monthName === undefined || dayText === undefined) {
    const at = zonedEpoch(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate(),
      hour,
      minute,
      zone,
    )
    return at === null ? null : at <= now ? at + 24 * 60 * 60_000 : at
  }
  const month = MONTHS.indexOf(monthName.toLowerCase())
  if (month < 0) return null
  const year = yearText === undefined ? today.getUTCFullYear() : Number(yearText)
  const at = zonedEpoch(year, month, Number(dayText), hour, minute, zone)
  if (at === null) return null
  // `Jan 2` read in late December belongs to next year.
  if (yearText === undefined && at < now - 24 * 60 * 60_000)
    return zonedEpoch(year + 1, month, Number(dayText), hour, minute, zone)
  return at
}

const USAGE_LINE =
  /^\s*Current (session|week)(?:\s*\(([^)]+)\))?\s*:\s*(\d+(?:\.\d+)?)%\s*used(?:\s*[·•-]\s*resets\s+(.+?))?\s*$/i

/**
 * The limit windows in Claude Code's `/usage` text: the 5-hour session, the week across all
 * models, and any week kept for one model. Lines it does not know are skipped, so a CLI that
 * adds a section only shows less.
 */
export function claudeWindowsFromUsageText(
  text: string,
  now: number,
  localZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): ProviderUsageWindow[] {
  const windows: ProviderUsageWindow[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = USAGE_LINE.exec(line)
    if (match === null) continue
    const [, span, scope, percent, reset] = match
    const session = span?.toLowerCase() === 'session'
    const model = scope !== undefined && !/^all models$/i.test(scope.trim()) ? scope.trim() : null
    const durationMinutes = session ? SESSION_MINUTES : WEEK_MINUTES
    const key = session
      ? 'session'
      : model === null
        ? 'weekly'
        : `weekly-${model.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
    if (windows.some((window) => window.key === key)) continue
    windows.push({
      key,
      label: model === null ? usageWindowLabel(durationMinutes) : `Weekly · ${model.slice(0, 40)}`,
      usedPercent: Math.max(0, Number(percent)),
      resetsAt: reset === undefined ? null : parseResetText(reset, now, localZone),
      durationMinutes,
    })
  }
  return windows
}

function codexLiveWindow(key: string, value: unknown): ProviderUsageWindow | null {
  const window = recordOf(value)
  const usedPercent = finiteNumber(window?.usedPercent)
  if (window === null || usedPercent === null) return null
  const minutes = finiteNumber(window.windowDurationMins)
  const durationMinutes = minutes !== null && minutes > 0 ? minutes : null
  const resetsAt = finiteNumber(window.resetsAt)
  return {
    key,
    label: usageWindowLabel(durationMinutes),
    usedPercent: Math.max(0, usedPercent),
    resetsAt: resetsAt !== null && resetsAt > 0 ? resetsAt * 1000 : null,
    durationMinutes,
  }
}

/** The windows and plan in a Codex app-server `account/rateLimits/read` result. */
export function codexLimitsFromRateLimits(
  result: unknown,
): { windows: ProviderUsageWindow[]; plan: string | null } | null {
  const limits = recordOf(recordOf(result)?.rateLimits)
  if (limits === null) return null
  const windows = [
    codexLiveWindow('primary', limits.primary),
    codexLiveWindow('secondary', limits.secondary),
  ].filter((window): window is ProviderUsageWindow => window !== null)
  // Limits kept apart from the main one (a model with its own quota) follow it, named.
  const byId = recordOf(recordOf(result)?.rateLimitsByLimitId)
  for (const [id, value] of Object.entries(byId ?? {})) {
    const extra = recordOf(value)
    if (extra === null || id === limits.limitId) continue
    const name = typeof extra.limitName === 'string' && extra.limitName ? extra.limitName : id
    for (const [slot, raw] of [
      ['primary', extra.primary],
      ['secondary', extra.secondary],
    ] as const) {
      const window = codexLiveWindow(`${id}-${slot}`, raw)
      if (window !== null)
        windows.push({ ...window, label: `${window.label} · ${name.slice(0, 40)}` })
    }
  }
  return { windows, plan: planName(limits.planType) }
}

/** The ledger's window for models: the same month the tracked lines cover. */
const LEDGER_MODEL_DAYS = 30

/**
 * What Adamant's own Cursor runs spent, from the ledger the host writes one JSON line per run
 * to: models over the last month, largest first, and the last `USAGE_DAILY_DAYS` days ending
 * today, oldest first, each run a session. Null when it holds no Cursor run in that time. Cursor
 * keeps an API key's usage on its servers, out of reach, so this counts only runs made here.
 */
export function cursorTokensFromLedger(text: string, now: Date): ClaudeUsageReading | null {
  const today = localDayMs(now)
  const since = now.getTime() - LEDGER_MODEL_DAYS * DAY_MS
  const models = new Map<string, ProviderModelUsage>()
  const days = new Map<number, { tokens: number; runs: number }>()
  for (const line of text.split('\n')) {
    const entry = parseRecord(line)
    if (entry === null || entry.provider !== 'cursor') continue
    const at = finiteNumber(entry.at)
    if (at === null || at < since || at > now.getTime() + DAY_MS) continue
    const name = typeof entry.model === 'string' && entry.model.length > 0 ? entry.model : 'auto'
    const spent: ProviderModelUsage = {
      model: name.slice(0, 120),
      inputTokens: count(entry.inputTokens),
      outputTokens: count(entry.outputTokens),
      cacheReadTokens: count(entry.cacheReadTokens),
      cacheWriteTokens: count(entry.cacheWriteTokens),
    }
    const total = modelTotal(spent)
    if (total === 0) continue
    const sum = models.get(spent.model)
    models.set(
      spent.model,
      sum === undefined
        ? spent
        : {
            model: spent.model,
            inputTokens: sum.inputTokens + spent.inputTokens,
            outputTokens: sum.outputTokens + spent.outputTokens,
            cacheReadTokens: sum.cacheReadTokens + spent.cacheReadTokens,
            cacheWriteTokens: sum.cacheWriteTokens + spent.cacheWriteTokens,
          },
    )
    const local = new Date(at)
    const day = localDayMs(local)
    const seen = days.get(day) ?? { tokens: 0, runs: 0 }
    days.set(day, { tokens: seen.tokens + total, runs: seen.runs + 1 })
  }
  if (models.size === 0) return null
  const daily: ProviderDailyUsage[] = []
  for (let offset = USAGE_DAILY_DAYS - 1; offset >= 0; offset--) {
    const day = today - offset * DAY_MS
    const seen = days.get(day)
    daily.push({
      date: dayString(day),
      tokens: seen?.tokens ?? 0,
      messages: null,
      sessions: seen?.runs ?? 0,
    })
  }
  return {
    models: [...models.values()].sort(
      (a, b) =>
        modelTotal(b) - modelTotal(a) || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
    ),
    daily,
  }
}
