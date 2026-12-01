import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROVIDER_DEFINITIONS, type ProviderUnavailableReason } from '@adamant/contract'
import { neonGatewayOptions } from '../../../neon/gateway.ts'
import { type ModelEndpoint } from '../adapter.ts'

export class SubscriptionExpiredError extends Error {
  readonly reasonCode = 'subscription_expired' as const
  constructor(message = 'Codex subscription expired. Sign in again with the Codex CLI.') {
    super(message)
    this.name = 'SubscriptionExpiredError'
  }
}

export class SubscriptionSignedOutError extends Error {
  readonly reasonCode = 'signed_out' as const
  constructor(message = 'Codex is not signed in with ChatGPT. Sign in with the Codex CLI.') {
    super(message)
    this.name = 'SubscriptionSignedOutError'
  }
}

export class WorkerUnconfiguredError extends Error {
  readonly reasonCode = 'worker_unconfigured' as const
  constructor(message = 'The healing worker has no provider configured.') {
    super(message)
    this.name = 'WorkerUnconfiguredError'
  }
}

/**
 * Codex runs on the CLI's own ChatGPT login (the terminal account), with no
 * API key kept for it. The heal client speaks the Responses API, so it borrows
 * that same login for the request and leaves the file where the CLI stored it.
 */
const CODEX_RESPONSES_BASE = 'https://chatgpt.com/backend-api/codex'
const MAX_AUTH_BYTES = 65_536
const MAX_CONFIG_BYTES = 1_000_000
const EXPIRY_SKEW_MS = 60_000

export function codexHome(env: NodeJS.ProcessEnv): string {
  const configured = env.CODEX_HOME
  if (configured && configured.trim()) return configured
  return join(homedir(), '.codex')
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function readBounded(path: string, maxBytes: number): string | undefined {
  let size: number
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    size = stat.size
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw new Error('Codex login could not be read. Sign in again with the Codex CLI.', {
      cause: error,
    })
  }
  if (size > maxBytes) {
    throw new Error('Codex login could not be read. Sign in again with the Codex CLI.')
  }
  return readFileSync(path, 'utf8')
}

function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined
  return (value as Record<string, unknown>)[key]
}

function text(value: unknown, key: string): string | undefined {
  const found = field(value, key)
  return typeof found === 'string' && found.length > 0 ? found : undefined
}

function tokenStillValid(token: string, nowMs: number): boolean {
  const payload = token.split('.')[1]
  if (!payload) return false
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    const exp = field(parsed, 'exp')
    return typeof exp === 'number' && exp * 1000 > nowMs + EXPIRY_SKEW_MS
  } catch {
    return false
  }
}

function configuredModel(home: string): string | undefined {
  let raw: string | undefined
  try {
    raw = readBounded(join(home, 'config.toml'), MAX_CONFIG_BYTES)
  } catch {
    return undefined
  }
  if (!raw) return undefined
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || line.startsWith(' ') || line.startsWith('\t')) {
      continue
    }
    const match = /^model\s*=\s*"([^"]+)"\s*$/.exec(trimmed)
    const model = match?.[1]
    if (model) return model
  }
  return undefined
}

/** The CLI's ChatGPT login, or undefined when Codex has no auth file. */
export function readCodexSubscription(
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): ModelEndpoint | undefined {
  const home = codexHome(env)
  const raw = readBounded(join(home, 'auth.json'), MAX_AUTH_BYTES)
  if (raw === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Codex login could not be read. Sign in again with the Codex CLI.')
  }
  if (text(parsed, 'auth_mode') !== 'chatgpt') {
    throw new SubscriptionSignedOutError(
      'Codex is not signed in with ChatGPT. Sign in with the Codex CLI.',
    )
  }
  const tokens = field(parsed, 'tokens')
  const apiKey = text(tokens, 'access_token')
  const accountId = text(tokens, 'account_id')
  if (!apiKey || !accountId || !tokenStillValid(apiKey, nowMs)) {
    throw new SubscriptionExpiredError(
      'Codex subscription expired. Sign in again with the Codex CLI.',
    )
  }
  const model = configuredModel(home)
  return {
    apiKey,
    baseURL: CODEX_RESPONSES_BASE,
    defaultHeaders: { 'ChatGPT-Account-Id': accountId },
    stream: true,
    ...(model ? { model } : {}),
  }
}

const SIGNED_OUT = 'Sign in with the Codex CLI on this machine to heal with your subscription.'

/** One way the worker can reach an OpenAI-style model API here, and what it would be reached with. */
export type OpenAiSource = { readonly via: string; readonly endpoint: ModelEndpoint }

/**
 * The first source this machine has, in order: the Codex CLI login, then an optional gateway or
 * `OPENAI_API_KEY`. The device subscription is the one a heal uses when nobody has set a key.
 * An expired or API-key Codex login is not a verdict on the other sources: a gateway or key that
 * is set still works, and the login's own error is what remains when none is.
 */
/**
 * The Codex login the person connected from their computer, as the worker receives it for one of
 * their heals (see `credentialEnv`): an access token and its account, never a refresh token. It is
 * used until it expires and never renewed here, because renewing would sign the Codex CLI on the
 * person's computer out; the desktop app sends the renewed one when the CLI renews it.
 */
export function readSyncedCodexLogin(
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): ModelEndpoint | undefined {
  const apiKey = env.ADAMANT_CODEX_ACCESS_TOKEN?.trim()
  const accountId = env.ADAMANT_CODEX_ACCOUNT_ID?.trim()
  if (!apiKey || !accountId) return undefined
  if (!tokenStillValid(apiKey, nowMs)) {
    throw new SubscriptionExpiredError(
      'The Codex login Adamant has for you expired. Open Adamant on your computer while signed in to the Codex CLI so it sends the current one, then retry the heal.',
    )
  }
  return {
    apiKey,
    baseURL: CODEX_RESPONSES_BASE,
    defaultHeaders: { 'ChatGPT-Account-Id': accountId },
    stream: true,
  }
}

export function openAiSource(env: NodeJS.ProcessEnv = process.env): {
  source: OpenAiSource | null
  unusable: unknown
  reasonCode?: ProviderUnavailableReason
} {
  let unusable: unknown
  // The person's own subscription first: a heal for them runs on it, wherever the worker is.
  try {
    const synced = readSyncedCodexLogin(env)
    if (synced) return { source: { via: 'Codex subscription', endpoint: synced }, unusable }
  } catch (error) {
    unusable = error
  }
  try {
    const subscription = readCodexSubscription(env)
    if (subscription) return { source: { via: 'Codex login', endpoint: subscription }, unusable }
  } catch (error) {
    unusable ??= error
  }
  const gateway = neonGatewayOptions(env)
  if (gateway) {
    const model = env.NEON_AI_MODEL
    return {
      source: {
        via: 'Neon AI gateway',
        endpoint: {
          apiKey: gateway.apiKey,
          baseURL: gateway.configuration.baseURL,
          responses: false,
          ...(model ? { model } : {}),
        },
      },
      unusable,
    }
  }
  const name = PROVIDER_DEFINITIONS.codex.apiKeyEnv
  const fromEnv = name === null ? undefined : env[name]?.trim()
  if (name !== null && fromEnv)
    return { source: { via: name, endpoint: { apiKey: fromEnv } }, unusable }

  let reasonCode: ProviderUnavailableReason = 'worker_unconfigured'
  if (unusable instanceof SubscriptionExpiredError) {
    reasonCode = 'subscription_expired'
  } else if (unusable instanceof SubscriptionSignedOutError) {
    reasonCode = 'signed_out'
  }
  return { source: null, unusable, reasonCode }
}

/** A caller-supplied key (tests), then the first source this machine has. */
export function modelEndpoint(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ModelEndpoint {
  if (explicit) return { apiKey: explicit }
  const { source, unusable } = openAiSource(env)
  if (source) return source.endpoint
  throw unusable ?? new SubscriptionSignedOutError(SIGNED_OUT)
}
