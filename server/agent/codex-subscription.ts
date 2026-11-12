import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { neonGatewayOptions } from '../neon/gateway.ts'

/**
 * Codex runs on the CLI's own ChatGPT login (the terminal account), with no
 * API key kept for it. The heal client speaks the Responses API, so it borrows
 * that same login for the request and leaves the file where the CLI stored it.
 */
const CODEX_RESPONSES_BASE = 'https://chatgpt.com/backend-api/codex'
const MAX_AUTH_BYTES = 65_536
const MAX_CONFIG_BYTES = 1_000_000
const EXPIRY_SKEW_MS = 60_000

export type ModelEndpoint = {
  apiKey: string
  baseURL?: string
  defaultHeaders?: Record<string, string>
  model?: string
  /** Neon gateway speaks chat completions. Codex and OpenAI speak the Responses API. */
  responses?: boolean
  /** The ChatGPT subscription backend rejects a response that is not streamed. */
  stream?: boolean
}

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
    throw new Error('Codex is not signed in with ChatGPT. Sign in with the Codex CLI.')
  }
  const tokens = field(parsed, 'tokens')
  const apiKey = text(tokens, 'access_token')
  const accountId = text(tokens, 'account_id')
  if (!apiKey || !accountId || !tokenStillValid(apiKey, nowMs)) {
    throw new Error('Codex subscription expired. Sign in again with the Codex CLI.')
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

const SIGNED_OUT =
  'Sign in with the Codex CLI on this machine. The worker uses that ChatGPT subscription.'

/**
 * A caller-supplied key (tests), then the Codex CLI login on this machine,
 * then an optional gateway or `OPENAI_API_KEY`. The device subscription is
 * the one a heal uses when nobody has set a key.
 */
export function modelEndpoint(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ModelEndpoint {
  if (explicit) return { apiKey: explicit }
  // An expired or API-key Codex login is not a verdict on the other sources: a gateway or key
  // that is set still works, and the login's own error is what remains when none is.
  let unusable: unknown
  try {
    const subscription = readCodexSubscription(env)
    if (subscription) return subscription
  } catch (error) {
    unusable = error
  }
  const gateway = neonGatewayOptions(env)
  if (gateway) {
    const model = env.NEON_AI_MODEL
    return {
      apiKey: gateway.apiKey,
      baseURL: gateway.configuration.baseURL,
      responses: false,
      ...(model ? { model } : {}),
    }
  }
  const fromEnv = env.OPENAI_API_KEY
  if (fromEnv) return { apiKey: fromEnv }
  throw unusable ?? new Error(SIGNED_OUT)
}
