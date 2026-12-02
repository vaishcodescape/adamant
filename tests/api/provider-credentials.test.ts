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

/** A JWT shaped like a Codex access token; only its claims matter to the server. */
const jwt = (claims: Record<string, unknown>) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'c2ln'].join('.')
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600
const CLAUDE = `sk-ant-oat01-${'a'.repeat(40)}`

describe('subscription credentials', () => {
  it('keeps only the access token and account of a Codex login, never a refresh token', async () => {
    const store = createMemoryCredentialStore(env)
    const app = createProviderCredentialsRoute(store, auth, { env })
    const accessToken = jwt({
      exp: inAnHour(),
      'https://api.openai.com/profile': { email: 'dev@example.com' },
    })
    const res = await app.request(
      '/codex',
      put({ accessToken, accountId: 'acct-1234', refreshToken: 'rt_secret', idToken: 'x' }),
    )
    assert.equal(res.status, 200)
    const body = (await res.json()) as { key: { hint: string; email: string } }
    assert.equal(body.key.hint, '1234')
    assert.equal(body.key.email, 'dev@example.com')
    assert.ok(!JSON.stringify(body).includes(accessToken))
    const stored = await store.open(userId, 'codex')
    assert.deepEqual(JSON.parse(stored ?? ''), { accessToken, accountId: 'acct-1234' })
    assert.ok(!(stored ?? '').includes('rt_secret'))
    const kept = await app.request(
      '/codex',
      put({ accessToken, accountId: 'acct-1234', model: 'gpt-6.2-sol', refreshToken: 'rt_secret' }),
    )
    assert.equal(kept.status, 200)
    assert.deepEqual(JSON.parse((await store.open(userId, 'codex')) ?? ''), {
      accessToken,
      accountId: 'acct-1234',
      model: 'gpt-6.2-sol',
    })
    const dropped = await app.request(
      '/codex',
      put({ accessToken, accountId: 'acct-1234', model: 'gpt-6' }),
    )
    assert.equal(dropped.status, 200)
    assert.deepEqual(JSON.parse((await store.open(userId, 'codex')) ?? ''), {
      accessToken,
      accountId: 'acct-1234',
    })
    const read = (await (await app.request('/codex', { headers: authed })).json()) as {
      key: { hint: string }
    }
    assert.equal(read.key.hint, '1234')
    assert.ok(!JSON.stringify(read).includes(accessToken))
  })

  it('refuses an expired, malformed or incomplete Codex login', async () => {
    const app = createProviderCredentialsRoute(createMemoryCredentialStore(env), auth, { env })
    const expired = jwt({ exp: Math.floor(Date.now() / 1000) - 10 })
    for (const body of [
      { accessToken: expired, accountId: 'acct' },
      { accessToken: 'not-a-jwt', accountId: 'acct' },
      { accessToken: jwt({ exp: inAnHour() }), accountId: 'bad account' },
      { accessToken: jwt({ exp: inAnHour() }) },
      { accessToken: jwt({ sub: 'no-exp' }), accountId: 'acct' },
    ]) {
      assert.equal((await app.request('/codex', put(body))).status, 400, JSON.stringify(body))
    }
  })

  it('saves a Claude Code token from `claude setup-token` and refuses anything else', async () => {
    const store = createMemoryCredentialStore(env)
    const app = createProviderCredentialsRoute(store, auth, { env })
    assert.equal((await app.request('/claude', put({ token: 'sk-ant-api03-nope' }))).status, 400)
    assert.equal((await app.request('/claude', put({}))).status, 400)
    const res = await app.request('/claude', put({ token: CLAUDE }))
    assert.equal(res.status, 200)
    assert.ok(!(await res.text()).includes(CLAUDE))
    assert.equal(await store.open(userId, 'claude'), CLAUDE)
    const removed = await app.request('/claude', { method: 'DELETE', headers: authed })
    assert.deepEqual(await removed.json(), { storable: true, key: null })
    assert.equal(await store.open(userId, 'claude'), null)
  })

  it('answers 503 for a subscription when the server cannot seal credentials', async () => {
    const app = createProviderCredentialsRoute(createMemoryCredentialStore(env), auth, { env: {} })
    assert.equal((await app.request('/claude', put({ token: CLAUDE }))).status, 503)
    const codex = { accessToken: jwt({ exp: inAnHour() }), accountId: 'acct' }
    assert.equal((await app.request('/codex', put(codex))).status, 503)
  })

  it('runs a heal on the owner’s subscriptions, never ones set on the server', async () => {
    const store = createMemoryCredentialStore(env)
    const base = {
      PATH: '/bin',
      OPENAI_API_KEY: 'sk-operator',
      CLAUDE_CODE_OAUTH_TOKEN: 'server-token',
      ADAMANT_CODEX_ACCESS_TOKEN: 'server',
      ADAMANT_CODEX_ACCOUNT_ID: 'server',
      ADAMANT_CODEX_MODEL: 'gpt-6',
    }
    const envFor = credentialEnv(store, base)
    const none = await envFor(userId)
    assert.equal(none.CLAUDE_CODE_OAUTH_TOKEN, undefined)
    assert.equal(none.ADAMANT_CODEX_ACCESS_TOKEN, undefined)
    assert.equal(none.ADAMANT_CODEX_ACCOUNT_ID, undefined)
    assert.equal(none.ADAMANT_CODEX_MODEL, undefined)
    assert.equal(none.OPENAI_API_KEY, 'sk-operator')
    const accessToken = jwt({ exp: inAnHour() })
    await store.save(userId, 'codex', JSON.stringify({ accessToken, accountId: 'acct' }), null)
    await store.save(userId, 'claude', CLAUDE, null)
    const mine = await envFor(userId)
    assert.equal(mine.ADAMANT_CODEX_ACCESS_TOKEN, accessToken)
    assert.equal(mine.ADAMANT_CODEX_ACCOUNT_ID, 'acct')
    assert.equal(mine.ADAMANT_CODEX_MODEL, undefined)
    await store.save(
      userId,
      'codex',
      JSON.stringify({ accessToken, accountId: 'acct', model: 'gpt-6.1-sol' }),
      null,
    )
    assert.equal((await envFor(userId)).ADAMANT_CODEX_MODEL, 'gpt-6.1-sol')
    await store.save(
      userId,
      'codex',
      JSON.stringify({ accessToken, accountId: 'acct', model: 'gpt-6' }),
      null,
    )
    assert.equal((await envFor(userId)).ADAMANT_CODEX_MODEL, undefined)
    assert.equal(mine.CLAUDE_CODE_OAUTH_TOKEN, CLAUDE)
    assert.equal((await envFor(other)).CLAUDE_CODE_OAUTH_TOKEN, undefined)
    await store.save(userId, 'codex', 'not json', null)
    assert.equal((await envFor(userId)).ADAMANT_CODEX_ACCESS_TOKEN, undefined)
  })
})
