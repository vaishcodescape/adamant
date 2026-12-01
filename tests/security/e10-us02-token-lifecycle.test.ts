import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import { createGitHubClient, GitHubApiError, type FetchLike } from '../../server/worker/github.ts'
import { createAuthMiddleware, readSessionToken } from '../../server/api/middleware/auth.ts'
import { Hono } from 'hono'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

describe('E10 US-02 — Token lifecycle, revocation, expiry & exposure boundary', () => {
  it('evicts a cached installation token on HTTP 401 revocation so subsequent calls re-mint cleanly', async () => {
    let mintSeq = 0
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/access_tokens')) {
        mintSeq += 1
        return Response.json({ token: `ghs_tok_${mintSeq}`, expires_at: expiresAt })
      }
      const auth = String((init?.headers as Record<string, string>)?.authorization ?? '')
      if (auth === 'Bearer ghs_tok_1') {
        return new Response(JSON.stringify({ message: 'Bad credentials: secret=leak' }), {
          status: 401,
        })
      }
      return Response.json({ commit: { sha: '0'.repeat(40) } })
    }

    const client = createGitHubClient(
      { appId: '42', privateKey, apiBaseUrl: 'https://api.github.test' },
      fetchImpl,
    )

    // First API call gets 401 with revoked token ghs_tok_1 -> must reject without echoing body and evict cache.
    await assert.rejects(
      () => client.branchHead({ installationId: '77', owner: 'acme', name: 'api', branch: 'main' }),
      (err: unknown) => {
        assert.ok(err instanceof GitHubApiError)
        assert.equal(err.status, 401)
        assert.equal(err.message.includes('ghs_tok_1'), false)
        assert.equal(err.message.includes('secret=leak'), false)
        return true
      },
    )

    // Second call must re-mint ghs_tok_2 instead of looping on the evicted token.
    const sha = await client.branchHead({
      installationId: '77',
      owner: 'acme',
      name: 'api',
      branch: 'main',
    })
    assert.equal(sha, '0'.repeat(40))
    assert.equal(mintSeq, 2)
  })

  it('supports explicit installation cache invalidation across both scoped and unscoped entries', async () => {
    let mints = 0
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    const client = createGitHubClient(
      { appId: '42', privateKey, apiBaseUrl: 'https://api.github.test' },
      async () => {
        mints += 1
        return Response.json({ token: `ghs_${mints}`, expires_at: expiresAt })
      },
    )

    assert.equal(await client.installationToken('55'), 'ghs_1')
    assert.equal(await client.installationToken('55', { repositories: ['repo-a'] }), 'ghs_2')
    assert.equal(await client.installationToken('66'), 'ghs_3')
    assert.equal(mints, 3)

    // Evict only installation 55 -> 66 remains cached while 55 and 55+scope re-mint.
    client.invalidateInstallationToken('55')
    assert.equal(await client.installationToken('66'), 'ghs_3')
    assert.equal(await client.installationToken('55'), 'ghs_4')
    assert.equal(await client.installationToken('55', { repositories: ['repo-a'] }), 'ghs_5')
    assert.equal(mints, 5)
  })

  it('rejects path-traversal and query-injection installation IDs before minting', async () => {
    let hit = false
    const client = createGitHubClient(
      { appId: '42', privateKey, apiBaseUrl: 'https://api.github.test' },
      async () => {
        hit = true
        return Response.json({ token: 'ghs_bad' })
      },
    )

    for (const badId of ['', '99/../../users', '99?admin=true', '..', '.']) {
      await assert.rejects(
        () => client.installationToken(badId),
        (err: unknown) => err instanceof GitHubApiError && err.status === 400,
      )
    }
    assert.equal(hit, false)
  })

  it('refuses session tokens in query strings and rejects malformed explicit tokens without cookie fallback', async () => {
    let checked = false
    const app = new Hono()
    app.use(
      '*',
      createAuthMiddleware({
        authenticate: async (token) => {
          checked = true
          return token === 'valid_session_token_value_123'
            ? { sessionId: 's1', userId: 'u1' }
            : null
        },
      }),
    )
    app.get('/whoami', (c) => c.json({ ok: true, tokenSeen: Boolean(readSessionToken(c)) }))

    // Query parameter must never authenticate.
    const queryAttempt = await app.request('/whoami?token=valid_session_token_value_123')
    assert.equal(queryAttempt.status, 401)
    assert.equal(checked, false)

    // Bad explicit header must NOT fall back to a valid cookie.
    const fallbackAttempt = await app.request('/whoami', {
      headers: {
        ADAMANT_SESSION: 'bad token with spaces!',
        Cookie: 'adamant_session=valid_session_token_value_123',
      },
    })
    assert.equal(fallbackAttempt.status, 401)
    assert.equal(checked, false)
  })
})
