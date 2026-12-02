import {
  PROVIDER_SHORT_LABELS,
  type HealProvider,
  type ProviderUnavailableReason,
} from '@adamant/contract'

/**
 * A provider refused work because a usage or rate limit was reached. `resetsAt` is when it said
 * the limit lifts, or null when it did not say. `quota` is a limit that a wait does not lift (an
 * API account out of credit), so only another provider can carry on.
 */
export class ProviderLimitError extends Error {
  readonly provider: HealProvider
  readonly resetsAt: Date | null
  readonly quota: boolean
  constructor(
    provider: HealProvider,
    message: string,
    options: { resetsAt?: Date | null; quota?: boolean; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProviderLimitError'
    this.provider = provider
    this.resetsAt = options.resetsAt ?? null
    this.quota = options.quota ?? false
  }
}

/**
 * The provider cannot run on this machine as it stands: no credential, a login that expired, a
 * CLI that is not installed. Waiting does not help, so a heal moves on or fails with this.
 */
export class ProviderUnavailableError extends Error {
  readonly provider: HealProvider
  readonly reasonCode: ProviderUnavailableReason
  constructor(
    provider: HealProvider,
    message: string,
    options: { reasonCode?: ProviderUnavailableReason | undefined; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProviderUnavailableError'
    this.provider = provider
    this.reasonCode = options.reasonCode ?? 'signed_out'
  }
}

/** Every configured choice needs a provider setup change before it can run. */
export class ProvidersUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProvidersUnavailableError'
  }
}

/**
 * Every provider the work may run on is limited (or it keeps to one that is), so it waits for
 * `resumeAt` instead of failing: a heal is queued again for then without spending an attempt, and
 * an agent task is retried then instead of after the usual backoff.
 */
export class ProvidersLimitedError extends Error {
  readonly resumeAt: Date
  readonly provider: HealProvider
  constructor(provider: HealProvider, resumeAt: Date, message: string) {
    super(message)
    this.name = 'ProvidersLimitedError'
    this.provider = provider
    this.resumeAt = resumeAt
  }
}

export const PROVIDER_LABEL = PROVIDER_SHORT_LABELS

// Free text is a last resort for CLIs, whose output also carries tool results and test logs. It
// names phrases a provider says, never a bare status number or a word like "quota" or
// "authenticat", which a failing test's output can contain. Structured status and code fields
// are checked first by the caller.
const LIMIT_TEXT =
  /usage limit|rate limit|rate_limit|too many requests|limit reached|limit has been reached|hit your limit|out of (?:credits|usage)|exceeded your current quota|quota (?:exceeded|exhausted)|insufficient_quota/i
const QUOTA_TEXT =
  /insufficient_quota|exceeded your current quota|credit balance is too low|billing/i
const AUTH_TEXT =
  /not logged in|please (?:run .*)?log ?in|login required|sign in again|authentication[ _](?:error|required)|\bunauthori[sz]ed\b|invalid api key|invalid x-api-key|api key (?:is )?(?:missing|invalid)/i

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}

function headerOf(error: unknown, name: string): string | undefined {
  const headers = field(error, 'headers')
  if (headers === undefined || headers === null) return undefined
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined
  }
  const found = field(headers, name) ?? field(headers, name.toLowerCase())
  return typeof found === 'string' ? found : undefined
}

/** `6m0s`, `1.5s`, `250ms`, `2h3m`: the duration form OpenAI's rate-limit headers use. */
export function parseDurationMs(text: string): number | null {
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)]
  if (parts.length === 0) return null
  let total = 0
  for (const [, amount, unit] of parts) {
    const value = Number(amount)
    total +=
      unit === 'h'
        ? value * 3_600_000
        : unit === 'm'
          ? value * 60_000
          : unit === 's'
            ? value * 1000
            : value
  }
  return total
}

/** An instant from a header value: seconds to wait, an epoch, an ISO time, or an HTTP date. */
function instantFrom(value: string | undefined, now: Date): Date | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const number = Number(trimmed)
    // A bare number is seconds to wait unless it is plainly an epoch.
    if (number > 1_000_000_000_000) return new Date(number)
    if (number > 1_000_000_000) return new Date(number * 1000)
    return new Date(now.getTime() + number * 1000)
  }
  const duration = /^[\d.hms]+$/.test(trimmed) ? parseDurationMs(trimmed) : null
  if (duration !== null) return new Date(now.getTime() + duration)
  const parsed = Date.parse(trimmed)
  return Number.isNaN(parsed) ? null : new Date(parsed)
}

/** The latest reset a rate-limited HTTP response named in its headers or its body. */
function resetFromResponse(error: unknown, now: Date): Date | null {
  const candidates = [
    'retry-after',
    'anthropic-ratelimit-unified-reset',
    'anthropic-ratelimit-requests-reset',
    'anthropic-ratelimit-tokens-reset',
    'x-ratelimit-reset-requests',
    'x-ratelimit-reset-tokens',
  ].map((name) => instantFrom(headerOf(error, name), now))
  // The ChatGPT subscription backend says when the window resets in its error body.
  const body = field(error, 'error') ?? field(error, 'body')
  const seconds =
    field(body, 'resets_in_seconds') ?? field(field(body, 'error'), 'resets_in_seconds')
  if (typeof seconds === 'number') candidates.push(new Date(now.getTime() + seconds * 1000))
  const at = field(body, 'resets_at') ?? field(field(body, 'error'), 'resets_at')
  if (typeof at === 'number') candidates.push(new Date(at > 1e12 ? at : at * 1000))
  const found = candidates.filter((date): date is Date => date !== null && date > now)
  if (found.length === 0) return null
  return new Date(Math.max(...found.map((date) => date.getTime())))
}

const UNITS_MS: Readonly<Record<string, number>> = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
}

/** The next time a wall-clock time such as `3pm` or `14:05` comes round in local time. */
function nextClockTime(
  hours: number,
  minutes: number,
  meridiem: string | undefined,
  now: Date,
): Date {
  let hour = hours % 12
  if (meridiem === undefined) hour = hours
  else if (meridiem.toLowerCase() === 'pm') hour += 12
  const at = new Date(now)
  at.setHours(hour, minutes, 0, 0)
  if (at <= now) at.setDate(at.getDate() + 1)
  return at
}

/**
 * When a limit a CLI printed lifts, from the ways the CLIs say it: an epoch after a `|` (Claude
 * Code's `usage limit reached|1731430800`), `try again in 2 days 3 hours`, `resets in 40 minutes`,
 * or a clock time (`resets 3pm`, `try again at 4:05 PM`). Null when the text names no time.
 */
export function parseResetFromText(text: string, now: Date): Date | null {
  const epoch = /\|(\d{10,13})\b/.exec(text)?.[1]
  if (epoch) {
    const value = Number(epoch)
    return new Date(value > 1e12 ? value : value * 1000)
  }
  const relative =
    /(?:try again|resets?|available again|retry)\s+in\s+((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)[\s,and]*)+)/i.exec(
      text,
    )?.[1]
  if (relative) {
    let total = 0
    for (const [, amount, unit] of relative.matchAll(
      /(\d+)\s*(day|hour|hr|minute|min|second|sec)/gi,
    )) {
      const key = (unit ?? '').toLowerCase()
      const name = key.startsWith('d')
        ? 'day'
        : key.startsWith('h')
          ? 'hour'
          : key.startsWith('m')
            ? 'minute'
            : 'second'
      total += Number(amount) * (UNITS_MS[name] ?? 0)
    }
    if (total > 0) return new Date(now.getTime() + total)
  }
  const clock =
    /(?:resets?|try again at|available again at|until)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(
      text,
    )
  if (clock && (clock[3] !== undefined || clock[2] !== undefined)) {
    return nextClockTime(Number(clock[1]), Number(clock[2] ?? 0), clock[3], now)
  }
  return null
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

// Only these words alone say the provider's own login lapsed. "token expired" or "session
// expired" can come from anything a heal touches (a GitHub installation token, a tool), so
// they only refine the reason once a 401/403 or other auth signal has already been seen.
const PROVIDER_EXPIRED_TEXT = /subscription (?:has )?expired|login (?:has )?expired/i
const EXPIRED_TEXT = /subscription expired|token expired|session expired|login expired/i
const INVALID_KEY_TEXT = /invalid api key|invalid x-api-key|incorrect api key|invalid_api_key/i
/** ChatGPT Codex accounts reject API model names such as `gpt-6`. Waiting and retrying sends the same name. */
const UNSUPPORTED_ACCOUNT_MODEL = /model is not supported when using Codex with a ChatGPT account/i

/** True when the account refused the model itself, so another attempt with the same name fails the same way. */
export function isUnsupportedAccountModel(error: unknown): boolean {
  const parts = [error]
  if (error instanceof Error && error.cause !== undefined) parts.push(error.cause)
  return parts.some((part) =>
    UNSUPPORTED_ACCOUNT_MODEL.test(
      part instanceof Error ? part.message : typeof part === 'string' ? part : '',
    ),
  )
}

/**
 * Reads a provider failure as a limit or a missing login, or returns null for anything else (a
 * bug, a bad patch, a network blip the SDK already retried). It looks at the HTTP status the API
 * clients attach, LangChain's error codes, and then the words, which is all a CLI leaves.
 */
export function classifyProviderError(
  provider: HealProvider,
  error: unknown,
  now: Date = new Date(),
): ProviderLimitError | ProviderUnavailableError | null {
  if (error instanceof ProviderLimitError || error instanceof ProviderUnavailableError) return error
  const status = field(error, 'status') ?? field(field(error, 'response'), 'status')
  const code = field(error, 'lc_error_code') ?? field(error, 'code')
  const text = [messageOf(error), messageOf(field(error, 'cause'))].join('\n')
  const label = PROVIDER_LABEL[provider]
  if (
    status === 429 ||
    code === 'MODEL_RATE_LIMIT' ||
    code === 'rate_limit_exceeded' ||
    LIMIT_TEXT.test(text)
  ) {
    const quota = code === 'insufficient_quota' || QUOTA_TEXT.test(text)
    const resetsAt = resetFromResponse(error, now) ?? parseResetFromText(text, now)
    return new ProviderLimitError(
      provider,
      quota
        ? `${label} has no quota left on this account.`
        : `${label} reached its usage limit${resetsAt ? ` until ${resetsAt.toISOString()}` : ''}.`,
      { resetsAt, quota, cause: error },
    )
  }
  if (
    status === 401 ||
    status === 403 ||
    code === 'MODEL_AUTHENTICATION' ||
    AUTH_TEXT.test(text) ||
    INVALID_KEY_TEXT.test(text) ||
    PROVIDER_EXPIRED_TEXT.test(text)
  ) {
    let reasonCode: ProviderUnavailableReason = 'signed_out'
    let message = `${label} is not signed in on this machine.`
    if (EXPIRED_TEXT.test(text)) {
      reasonCode = 'subscription_expired'
      message = `${label} subscription expired. Sign in again.`
    } else if (INVALID_KEY_TEXT.test(text)) {
      reasonCode = 'invalid_key'
      message = `${label} API key is invalid.`
    }
    return new ProviderUnavailableError(provider, message, {
      reasonCode,
      cause: error,
    })
  }
  if (isUnsupportedAccountModel(error)) {
    return new ProviderUnavailableError(
      provider,
      `${label} cannot use that model on a ChatGPT account. Choose a model the account supports.`,
      { reasonCode: 'worker_unconfigured', cause: error },
    )
  }
  return null
}

/** How long a limit that named no reset is assumed to last before the provider is tried again. */
export const DEFAULT_LIMIT_COOLDOWN_MS = 30 * 60_000
/** No heal waits longer than this; a limit further out fails it, with the reason. */
export const MAX_LIMIT_WAIT_MS = 7 * 24 * 60 * 60_000

/** When a provider limited at `now` may be tried again. */
export function limitedUntil(limit: ProviderLimitError, now: Date): Date {
  const resetsAt = limit.resetsAt
  if (resetsAt !== null && resetsAt > now) return resetsAt
  return new Date(now.getTime() + DEFAULT_LIMIT_COOLDOWN_MS)
}

/**
 * Which providers are limited and until when. Shared by every heal the worker runs, so one that
 * hit a limit spares the next from trying the same provider again before it resets.
 */
export interface ProviderLimitStore {
  /** Limits still in force at `now`, by provider. */
  active(now: Date): Promise<Map<HealProvider, Date>>
  record(provider: HealProvider, until: Date, reason: string): Promise<void>
}

/** For tests and for a worker without a database. */
export function createMemoryLimitStore(): ProviderLimitStore {
  const limits = new Map<HealProvider, Date>()
  return {
    async active(now) {
      return new Map([...limits].filter(([, until]) => until > now))
    },
    async record(provider, until) {
      const current = limits.get(provider)
      if (current === undefined || current < until) limits.set(provider, until)
    },
  }
}
