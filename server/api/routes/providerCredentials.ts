import { Hono, type MiddlewareHandler } from 'hono'
import { createAuthMiddleware, type AuthVariables } from '../middleware/auth.ts'
import { checkCursorKey } from '../../shared/cursor-key.ts'
import {
  canSealCredentials,
  CredentialsUnavailableError,
  type CredentialProvider,
  type CredentialStore,
} from '../../shared/provider-credentials.ts'

const KEY = /^[\x21-\x7e]{8,512}$/
const BODY_ERROR = 'Send {"apiKey": "<your Cursor API key>"}.'
const CODEX_ERROR =
  'Send {"accessToken", "accountId"} from a current ChatGPT login of the Codex CLI. Run `codex login` and try again.'
const CLAUDE_ERROR =
  'Send {"token": "<the token `claude setup-token` printed>"}. Run `claude setup-token` in a terminal to make one.'
const CLAUDE_TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/
const CODEX_ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/
const MAX_CODEX_TOKEN = 16_384

/** A JWT's claims, or null when the value is not one. The signature is OpenAI's to check. */
function claims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'))
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * The Codex login a body carries, checked without calling OpenAI: an unexpired access token and
 * its account. Anything else in the body (a refresh token, say) is dropped, never stored.
 */
export function codexLoginOf(
  body: unknown,
  now = Date.now(),
): {
  accessToken: string
  accountId: string
  email: string | null
  model?: string
} | null {
  if (typeof body !== 'object' || body === null) return null
  const record = body as Record<string, unknown>
  const { accessToken, accountId } = record
  if (typeof accessToken !== 'string' || typeof accountId !== 'string') return null
  if (accessToken.length > MAX_CODEX_TOKEN || !CODEX_ACCOUNT.test(accountId)) return null
  const model = codexModelOf(record.model)
  const payload = claims(accessToken)
  const exp = payload?.exp
  if (typeof exp !== 'number' || exp * 1000 <= now) return null
  const profile = payload?.['https://api.openai.com/profile']
  const email =
    typeof profile === 'object' && profile !== null && 'email' in profile
      ? (profile as { email?: unknown }).email
      : payload?.email
  return {
    accessToken,
    accountId,
    email: typeof email === 'string' ? email.slice(0, 320) : null,
    ...(model ? { model } : {}),
  }
}

const CODEX_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

/** Dropped when it is missing or the API default `gpt-6`, which a ChatGPT account rejects. */
function codexModelOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const model = value.trim()
  if (model === 'gpt-6' || !CODEX_MODEL.test(model)) return undefined
  return model
}

/**
 * The Cursor API key the desktop app's Providers settings hold, kept here as well so the heals
 * the worker runs for this user can use Cursor. The key goes in and is never sent back out:
 * reads answer with its last four characters and the account it belongs to.
 */
export function createProviderCredentialsRoute(
  store: CredentialStore,
  requireSession: MiddlewareHandler = createAuthMiddleware(),
  options: { fetch?: typeof globalThis.fetch; env?: NodeJS.ProcessEnv } = {},
) {
  const env = options.env ?? process.env
  const route = new Hono<{ Variables: AuthVariables }>()
  route.use('*', requireSession)

  route.get('/cursor', async (c) => {
    const saved = await store.summary(c.get('userId'), 'cursor')
    return c.json({ storable: canSealCredentials(env), key: saved })
  })

  route.put('/cursor', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { apiKey?: unknown } | null
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!KEY.test(apiKey)) return c.json({ error: BODY_ERROR }, 400)
    if (!canSealCredentials(env))
      return c.json({ error: new CredentialsUnavailableError().message }, 503)
    let check: Awaited<ReturnType<typeof checkCursorKey>>
    try {
      check = await checkCursorKey(apiKey, options.fetch)
    } catch {
      return c.json({ error: 'Cursor could not be reached to check the key. Try again.' }, 502)
    }
    if (!check.valid) return c.json({ error: 'Cursor did not accept that API key.' }, 400)
    const saved = await store.save(c.get('userId'), 'cursor', apiKey, check.email)
    return c.json({ storable: true, key: saved })
  })

  route.delete('/cursor', async (c) => {
    await store.remove(c.get('userId'), 'cursor')
    return c.json({ storable: canSealCredentials(env), key: null })
  })

  for (const provider of ['codex', 'claude'] as const satisfies readonly CredentialProvider[]) {
    route.get(`/${provider}`, async (c) => {
      const saved = await store.summary(c.get('userId'), provider)
      return c.json({ storable: canSealCredentials(env), key: saved })
    })
    route.delete(`/${provider}`, async (c) => {
      await store.remove(c.get('userId'), provider)
      return c.json({ storable: canSealCredentials(env), key: null })
    })
  }

  route.put('/codex', async (c) => {
    const login = codexLoginOf(await c.req.json().catch(() => null))
    if (login === null) return c.json({ error: CODEX_ERROR }, 400)
    if (!canSealCredentials(env))
      return c.json({ error: new CredentialsUnavailableError().message }, 503)
    const value = JSON.stringify({
      accessToken: login.accessToken,
      accountId: login.accountId,
      ...(login.model ? { model: login.model } : {}),
    })
    const saved = await store.save(
      c.get('userId'),
      'codex',
      value,
      login.email,
      login.accountId.slice(-4),
    )
    return c.json({ storable: true, key: saved })
  })

  route.put('/claude', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null
    const token = typeof body?.token === 'string' ? body.token.trim() : ''
    if (!CLAUDE_TOKEN.test(token) || token.length > 512) return c.json({ error: CLAUDE_ERROR }, 400)
    if (!canSealCredentials(env))
      return c.json({ error: new CredentialsUnavailableError().message }, 503)
    const saved = await store.save(c.get('userId'), 'claude', token, null)
    return c.json({ storable: true, key: saved })
  })

  return route
}
