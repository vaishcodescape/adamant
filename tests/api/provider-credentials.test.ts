import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { createProviderCredentialsRoute } from '../../server/api/routes/providerCredentials.ts'
import {
  createMemoryCredentialStore,
  credentialEnv,
  openCredential,
  sealCredential,
} from '../../server/shared/provider-credentials.ts'

const session = 'secret'
const userId = '00000000-0000-0000-0000-000000000001'
const other = '00000000-0000-0000-0000-000000000002'
const authed = { Authorization: `Bearer ${session}` }
const auth = createAuthMiddleware({
  authenticate: async (token) => (token === session ? { sessionId: 's', userId } : null),
})
const env = { ADAMANT_CREDENTIALS_KEY: randomBytes(32).toString('base64') }
const KEY = 'crsr_0123456789abcdef'

/** Cursor's `/v0/me`, answering for one key. */
const cursor =
  (good: string): typeof globalThis.fetch =>
  async (_url, init) => {
    const header = new Headers(init?.headers).get('authorization') ?? ''
    const sent = Buffer.from(header.replace(/^Basic /, ''), 'base64')
      .toString()
      .replace(/:$/, '')
    return sent === good
      ? Response.json({ apiKeyName: 'adamant', userEmail: 'dev@example.com' })
      : new Response('{"error":"unauthorized"}', { status: 401 })
  }

const put = (body: unknown) => ({
  method: 'PUT',
  headers: { ...authed, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('sealed provider credentials', () => {
  it('opens only for the user and provider it was sealed for, under the same key', () => {
    const sealed = sealCredential(KEY, userId, 'cursor', env)
    assert.ok(!sealed.includes(KEY))
    assert.equal(openCredential(sealed, userId, 'cursor', env), KEY)
    assert.equal(openCredential(sealed, other, 'cursor', env), null)
    const rotated = { ADAMANT_CREDENTIALS_KEY: randomBytes(32).toString('hex') }
    assert.equal(openCredential(sealed, userId, 'cursor', rotated), null)
    assert.equal(openCredential(sealed, userId, 'cursor', {}), null)
  })

  it('refuses to seal without a full-length key', () => {
    assert.throws(() => sealCredential(KEY, userId, 'cursor', {}), /ADAMANT_CREDENTIALS_KEY/)
    assert.throws(
      () => sealCredential(KEY, userId, 'cursor', { ADAMANT_CREDENTIALS_KEY: 'short' }),
      /ADAMANT_CREDENTIALS_KEY/,
    )
  })

  it('gives a heal the owner’s Cursor key and never the server’s own', async () => {
    const store = createMemoryCredentialStore(env)
    const base = { PATH: '/bin', CURSOR_API_KEY: 'crsr_server' }
    const envFor = credentialEnv(store, base)
    assert.equal((await envFor(userId)).CURSOR_API_KEY, undefined)
    assert.equal((await envFor(null)).CURSOR_API_KEY, undefined)
    await store.save(userId, 'cursor', KEY, null)
    assert.equal((await envFor(userId)).CURSOR_API_KEY, KEY)
    assert.equal((await envFor(other)).CURSOR_API_KEY, undefined)
    assert.equal((await envFor(userId)).PATH, '/bin')
  })
})

describe('provider credentials route', () => {
  it('needs a session', async () => {
    const app = createProviderCredentialsRoute(createMemoryCredentialStore(env), auth, { env })
    assert.equal((await app.request('/cursor')).status, 401)
  })

  it('saves a key Cursor accepts and never sends it back', async () => {
    const store = createMemoryCredentialStore(env)
    const app = createProviderCredentialsRoute(store, auth, { env, fetch: cursor(KEY) })
    const saved = await app.request('/cursor', put({ apiKey: KEY }))
    assert.equal(saved.status, 200)
    const read = await (await app.request('/cursor', { headers: authed })).text()
    assert.ok(!read.includes(KEY))
    assert.deepEqual(JSON.parse(read).key.hint, KEY.slice(-4))
    assert.equal(JSON.parse(read).key.email, 'dev@example.com')
    assert.equal(await store.open(userId, 'cursor'), KEY)

    const removed = await app.request('/cursor', { method: 'DELETE', headers: authed })
    assert.equal(((await removed.json()) as { key: unknown }).key, null)
    assert.equal(await store.open(userId, 'cursor'), null)
  })

  it('turns away a key Cursor rejects, a malformed body, and a server that cannot seal', async () => {
    const store = createMemoryCredentialStore(env)
    const app = createProviderCredentialsRoute(store, auth, { env, fetch: cursor(KEY) })
    assert.equal((await app.request('/cursor', put({ apiKey: 'crsr_wrong_key' }))).status, 400)
    assert.equal((await app.request('/cursor', put({ apiKey: 'has space key' }))).status, 400)
    assert.equal((await app.request('/cursor', put({}))).status, 400)
    assert.equal(store.rows.size, 0)

    const unsealed = createProviderCredentialsRoute(store, auth, { env: {}, fetch: cursor(KEY) })
    assert.equal((await unsealed.request('/cursor', put({ apiKey: KEY }))).status, 503)
    assert.equal(
      (
        (await (await unsealed.request('/cursor', { headers: authed })).json()) as {
          storable: boolean
        }
      ).storable,
      false,
    )
  })
})
