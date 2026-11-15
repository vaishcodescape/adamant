import { Hono, type MiddlewareHandler } from 'hono'
import { createAuthMiddleware, type AuthVariables } from '../middleware/auth.ts'
import { checkCursorKey } from '../../shared/cursor-key.ts'
import {
  canSealCredentials,
  CredentialsUnavailableError,
  type CredentialStore,
} from '../../shared/provider-credentials.ts'

const KEY = /^[\x21-\x7e]{8,512}$/
const BODY_ERROR = 'Send {"apiKey": "<your Cursor API key>"}.'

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

  return route
}
