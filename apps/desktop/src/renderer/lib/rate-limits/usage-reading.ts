import {
  type ProviderDailyUsage,
  type ProviderId,
  type ProviderModelUsage,
  type ProviderUsage,
  type ProviderUsageState,
  type ProviderUsageWindow,
} from '@adamant/desktop-contract'
import { countNoun, formatTokens } from '@/lib/rate-limits/format-tokens'
import { windowPercentText } from '@/lib/rate-limits/status-bar-window-text'
import {
  classifyUsageWindow,
  type RateLimitWindowSeverity,
} from '@/lib/rate-limits/window-severity'
import { PROVIDER_META } from '@/lib/providers/provider-meta'
import { formatRelativeTimestamp, formatResetCountdown } from '@/lib/relative-time'

/** One limit window as it stands now, which is not always as the CLI last wrote it. */
export interface UsageWindowReading {
  readonly key: string
  readonly label: string
  readonly usedPercent: number
  readonly resetsAt: number | null
  readonly durationMinutes: number | null
  /**
   * The window's reset time has passed since the CLI wrote the reading. The CLI has recorded
   * nothing in the new window (a newer reading would have replaced this one), so it stands
   * at zero rather than at the percentage of a window that is over.
   */
  readonly rolledOver: boolean
  readonly severity: RateLimitWindowSeverity
}

export function usageWindowReading(window: ProviderUsageWindow, now: number): UsageWindowReading {
  const rolledOver = window.resetsAt !== null && window.resetsAt <= now
  const usedPercent = rolledOver ? 0 : window.usedPercent
  return {
    key: window.key,
    label: window.label,
    usedPercent,
    resetsAt: window.resetsAt,
    durationMinutes: window.durationMinutes,
    rolledOver,
    severity: classifyUsageWindow(usedPercent, window.durationMinutes),
  }
}

export function usageWindowReadings(usage: ProviderUsage, now: number): UsageWindowReading[] {
  if (usage.state !== 'ready') return []
  return usage.windows.map((window) => usageWindowReading(window, now))
}

const SEVERITY_RANK: Readonly<Record<RateLimitWindowSeverity, number>> = {
  healthy: 0,
  running_low: 1,
  limited: 2,
}

/** The tightest of some windows, or null when there are none to judge. */
export function worstSeverity(
  windows: readonly UsageWindowReading[],
): RateLimitWindowSeverity | null {
  let worst: RateLimitWindowSeverity | null = null
  for (const window of windows) {
    if (worst === null || SEVERITY_RANK[window.severity] > SEVERITY_RANK[worst]) {
      worst = window.severity
    }
  }
  return worst
}

export function modelTotalTokens(model: ProviderModelUsage): number {
  return model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheWriteTokens
}

/** The last day the CLI counted: `daily` runs oldest first and ends on it. */
export function latestUsageDay(daily: readonly ProviderDailyUsage[]): ProviderDailyUsage | null {
  return daily.at(-1) ?? null
}

function localDay(now: number, daysBack: number): string {
  const date = new Date(now)
  date.setDate(date.getDate() - daysBack)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`
}

function dayDate(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (match === null) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

/** A `YYYY-MM-DD` day as a short date: `Oct 21`. */
export function formatUsageDay(day: string): string {
  return dayDate(day)?.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) ?? day
}

/** The same day with its weekday, for a tooltip: `Wed, Oct 21`. */
export function formatUsageDayLong(day: string): string {
  return (
    dayDate(day)?.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }) ?? day
  )
}

/** How a day reads beside a number: `today`, `yesterday`, or its short date. */
export function usageDayWord(day: string, now: number): string {
  if (day === localDay(now, 0)) return 'today'
  if (day === localDay(now, 1)) return 'yesterday'
  return formatUsageDay(day)
}

/** `formatRelativeTimestamp` capitalises for standing alone; inside a sentence it is lower case. */
export function relativeTimeInSentence(ago: string): string {
  return ago === 'Just now' || ago === 'Yesterday' ? ago.toLowerCase() : ago
}

/** `2h ago`, `just now`, `Oct 21`: when a window that rolled over reset, to follow "Reset". */
export function resetAgo(resetsAt: number, now: number): string {
  return relativeTimeInSentence(formatRelativeTimestamp(resetsAt, now))
}

/** One day of the chart, as its tooltip says it. */
export function usageDayTooltip(day: ProviderDailyUsage): string {
  const parts = [formatUsageDayLong(day.date), `${formatTokens(day.tokens)} tokens`]
  if (day.messages !== null) parts.push(countNoun(day.messages, 'message'))
  if (day.sessions !== null) parts.push(countNoun(day.sessions, 'session'))
  return parts.join(' · ')
}

/**
 * A token reading in a few characters, for a provider that reports no limit windows: the last
 * day the CLI counted (`1.2M today`, `65.9M Oct 21`), or its all-time total when it keeps no
 * days. Null when it reports no tokens at all.
 */
export function tokenReading(
  usage: ProviderUsage,
  now: number,
): { readonly value: string; readonly qualifier: string } | null {
  const latest = latestUsageDay(usage.daily)
  if (latest !== null) {
    return { value: formatTokens(latest.tokens), qualifier: usageDayWord(latest.date, now) }
  }
  if (usage.models.length === 0) return null
  const total = usage.models.reduce((sum, model) => sum + modelTotalTokens(model), 0)
  return { value: formatTokens(total), qualifier: 'total' }
}

/**
 * An AI-lines reading in a few characters, for an editor that counts lines (Cursor): today's,
 * as `1.2K AI lines today`. Null when it reports no lines.
 */
export function activityReading(
  usage: ProviderUsage,
  now: number,
): { readonly value: string; readonly qualifier: string } | null {
  const today = usage.activity?.daily.at(-1)
  if (today === undefined) return null
  return {
    value: `${formatTokens(today.lines)} AI lines`,
    qualifier: usageDayWord(today.date, now),
  }
}

const STATE_WORDS: Readonly<Record<ProviderUsageState, string>> = {
  ready: 'Local reading',
  'not-installed': 'Not installed',
  'no-data': 'No reading yet',
  unavailable: 'No local reading',
}

/** `Live` when the limits came from the account just now; otherwise what the state says. */
export function usageStateWord(usage: Pick<ProviderUsage, 'state' | 'live'>): string {
  return usage.state === 'ready' && usage.live ? 'Live' : STATE_WORDS[usage.state]
}

/** The sentence a provider with no reading shows. Main supplies it; these cover a gap. */
export function usageReason(usage: ProviderUsage): string {
  if (usage.reason !== null && usage.reason.length > 0) return usage.reason
  const meta = PROVIDER_META[usage.id]
  switch (usage.state) {
    case 'not-installed':
      return `Install the ${meta.binary} CLI to see its usage here.`
    case 'unavailable':
      return `${meta.label} keeps no usage on this computer.`
    case 'no-data':
    case 'ready':
      return `${meta.label} has not recorded any usage yet.`
  }
}

function windowClause(window: UsageWindowReading, now: number, named: boolean): string {
  const parts: string[] = []
  if (named) parts.push(window.label)
  if (window.rolledOver && window.resetsAt !== null) {
    parts.push(`reset ${resetAgo(window.resetsAt, now)}`)
  } else {
    parts.push(windowPercentText(window.usedPercent, 'used'))
    if (window.resetsAt !== null) {
      parts.push(`resets in ${formatResetCountdown(window.resetsAt, now)}`)
    }
  }
  return parts.join(' · ')
}

/**
 * What a status-bar segment says on hover: `Codex · 5h limit · 47% used · resets in 4h 7m;
 * Weekly limit · 32% used · resets in 3d`, a token count, or the reason there is no reading.
 */
export function usageSegmentTooltip(usage: ProviderUsage, now: number): string {
  const name = PROVIDER_META[usage.id].label
  if (usage.state !== 'ready') return `${name} · ${usageReason(usage)}`
  const windows = usageWindowReadings(usage, now)
  if (windows.length > 0) {
    const named = windows.length > 1
    return `${name} · ${windows.map((window) => windowClause(window, now, named)).join('; ')}`
  }
  const tokens = tokenReading(usage, now)
  if (tokens !== null) return `${name} · ${tokens.value} tokens ${tokens.qualifier}`
  const lines = activityReading(usage, now)
  if (lines === null) return `${name} · ${usageReason(usage)}`
  const share = usage.activity?.commitShare
  const commits =
    share === null || share === undefined ? '' : ` · ${share.percent}% of recent commits`
  return `${name} · ${lines.value} ${lines.qualifier}${commits}`
}

/**
 * The trigger's accessible name. `aria-label` overrides everything inside the button, so the
 * readings have to be in the name or a screen reader cannot reach them: one per provider.
 */
export function usageTriggerName(usages: readonly ProviderUsage[], now: number): string {
  const readings = usages.flatMap((usage) => {
    if (usage.state !== 'ready') return []
    const name = PROVIDER_META[usage.id].shortLabel
    const tightest = [...usageWindowReadings(usage, now)].sort(
      (a, b) => b.usedPercent - a.usedPercent,
    )[0]
    if (tightest !== undefined) {
      return [`${name} ${windowPercentText(tightest.usedPercent, 'used')}`]
    }
    const tokens = tokenReading(usage, now)
    if (tokens !== null) return [`${name} ${tokens.value} tokens ${tokens.qualifier}`]
    const lines = activityReading(usage, now)
    return lines === null ? [] : [`${name} ${lines.value} ${lines.qualifier}`]
  })
  return readings.length === 0 ? 'Usage' : `Usage: ${readings.join(', ')}`
}

/** The providers a surface draws, in the order main sent them, minus the hidden ones. */
export function shownUsages(
  usages: readonly ProviderUsage[],
  hiddenProviderIds: readonly ProviderId[],
): ProviderUsage[] {
  return usages.filter((usage) => !hiddenProviderIds.includes(usage.id))
}
