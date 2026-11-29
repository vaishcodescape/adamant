import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, describe, it } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import {
  codeForStatus,
  PUBLIC_ERROR_MESSAGES,
  PublicError,
  publicMessage,
  scrubEndpoints,
} from '../../packages/contract/src/errors.ts'
import { createDb } from '../../server/db/client.ts'
import { createGithubWebhookRoute } from '../../server/api/webhooks/github.ts'
import { createServerApp, shutdownGracefully } from '../../server/api/server.ts'
import { createNeonApp } from '../../server/neon/app.ts'
import { createNeonTokenVerifier } from '../../server/neon/auth.ts'
import { neonGatewayOptions } from '../../server/neon/gateway.ts'

describe('contract errors white-box coverage', () => {
  it('maps every HTTP status branch in codeForStatus', () => {
    assert.equal(codeForStatus(401), 'unauthorized')
    assert.equal(codeForStatus(403), 'forbidden')
    assert.equal(codeForStatus(404), 'not_found')
    assert.equal(codeForStatus(408), 'timeout')
    assert.equal(codeForStatus(504), 'timeout')
    assert.equal(codeForStatus(409), 'conflict')
    assert.equal(codeForStatus(412), 'conflict')
    assert.equal(codeForStatus(429), 'rate_limited')
    assert.equal(codeForStatus(502), 'unavailable')
    assert.equal(codeForStatus(503), 'unavailable')
    assert.equal(codeForStatus(500), 'internal')
    assert.equal(codeForStatus(418), 'internal')
  })

  it('constructs PublicError with default vs custom message and scrubs endpoints/paths', () => {
    const err = new PublicError('forbidden', undefined, { status: 403 })
    assert.equal(err.message, PUBLIC_ERROR_MESSAGES.forbidden)
    assert.equal(err.status, 403)
    assert.equal(err.code, 'forbidden')

    const withCause = new PublicError('timeout', 'Timed out', { cause: new Error('raw') })
    assert.ok(withCause.cause instanceof Error)

    assert.equal(
      scrubEndpoints('POST /runs failed on 10.0.0.1:8787 at /home/app/src/index.ts', {
        paths: true,
      }),
      'a request failed on a service at a path',
    )
    assert.equal(
      scrubEndpoints(
        'Failed to reach https://internal.example.com/docs. Troubleshooting URL: http://x.y',
      ),
      'Failed to reach a service.',
    )
    assert.equal(publicMessage(err), PUBLIC_ERROR_MESSAGES.forbidden)
    assert.equal(publicMessage({ weird: true }, 'Fallback'), 'Fallback')
    assert.equal(publicMessage('x'.repeat(1500)).length, 1000)
  })
})

describe('server.ts and github webhook error paths', () => {
  afterEach(() => {
    delete process.env.GITHUB_WEBHOOK_SECRET
  })

  it('mounts unavailable routes when database is omitted and protects auth', async () => {
    const app = createServerApp(undefined, {
      authenticate: async (token) => (token === 'ok' ? { sessionId: 's1', userId: 'u1' } : null),
    })

    const health = await app.request('/health')
    assert.equal(health.status, 200)

    const authStart = await app.request('/auth/github/cli/start', { method: 'POST' })
    assert.equal(authStart.status, 404)

    const settings = await app.request('/settings', {
      headers: { ADAMANT_SESSION: 'ok' },
    })
    assert.equal(settings.status, 503)

    const github = await app.request('/github/install', {
      headers: { ADAMANT_SESSION: 'ok' },
    })
    assert.equal(github.status, 503)

    const unknown = await app.request('/definitely-missing-route')
    assert.equal(unknown.status, 404)
  })

  it('returns 500 Internal server error when webhook service throws unexpectedly', async () => {
    process.env.GITHUB_WEBHOOK_SECRET = 'sec'
    const route = createGithubWebhookRoute({
      processEvent: async () => {
        throw new Error('boom')
      },
    })
    const body = JSON.stringify({ zen: 'ok' })
    const sig = `sha256=${createHmac('sha256', 'sec').update(body).digest('hex')}`
    const res = await route.request('/', {
      method: 'POST',
      body,
      headers: {
        'x-github-delivery': 'd-1',
        'x-github-event': 'ping',
        'x-hub-signature-256': sig,
      },
    })
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { error: 'Internal server error' })
  })

  it('gracefully closes HTTP server or forces exit on timeout', async () => {
    let closed = false
    const fakeServer = {
      close: (cb?: (err?: Error) => void) => {
        closed = true
        cb?.()
      },
      closeAllConnections: () => {},
    }
    const exitCodes: number[] = []
    await new Promise<void>((resolve) => {
      shutdownGracefully(fakeServer, {
        timeoutMs: 100,
        exit: (code) => {
          exitCodes.push(code)
          resolve()
        },
      })
    })
    assert.equal(closed, true)
    assert.deepEqual(exitCodes, [0])
  })
})

describe('neon gateway, JWT verifier, and app endpoints', () => {
  it('validates neonGatewayOptions branches', () => {
    assert.equal(neonGatewayOptions({}), undefined)
    assert.throws(() => neonGatewayOptions({ NEON_AI_GATEWAY_BASE_URL: 'https://gw.test' }))
    assert.throws(() =>
      neonGatewayOptions({
        NEON_AI_GATEWAY_BASE_URL: 'http://gw.test',
        NEON_AI_GATEWAY_TOKEN: 'tok',
      }),
    )
    assert.deepEqual(
      neonGatewayOptions({
        NEON_AI_GATEWAY_BASE_URL: 'https://gw.test///',
        NEON_AI_GATEWAY_TOKEN: 'tok',
      }),
      { apiKey: 'tok', configuration: { baseURL: 'https://gw.test/v1' } },
    )
  })

  it('verifies EdDSA JWTs against JWKS and serves /me, /profile, and /profile/live', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA')
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'k1'
    jwk.alg = 'EdDSA'

    const jwksServer = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ keys: [jwk] }))
    })
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))

    try {
      const address = jwksServer.address()
      assert.ok(address && typeof address === 'object')
      const base = `http://127.0.0.1:${address.port}`
      const verify = createNeonTokenVerifier(base, `${base}/.well-known/jwks.json`)

      assert.equal(await verify(undefined), null)
      assert.equal(await verify('Basic abc'), null)
      assert.equal(await verify('Bearer invalid.jwt.token'), null)

      const validJwt = await new SignJWT({ sub: 'sub-123' })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
        .setIssuer(base)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
      assert.equal(await verify(`Bearer ${validJwt}`), 'sub-123')

      const fakePool = {
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => {},
        }),
        query: async () => ({ rows: [] }),
        on: () => {},
      }
      const app = createNeonApp({
        pool: fakePool as unknown as Parameters<typeof createNeonApp>[0]['pool'],
        authBaseUrl: base,
        jwksUrl: `${base}/.well-known/jwks.json`,
        databaseName: 'neondb',
      })

      assert.equal((await app.request('/me')).status, 401)
      const badProfile = await app.request('/profile', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${validJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ displayName: 'x'.repeat(121) }),
      })
      assert.equal(badProfile.status, 400)

      const live503 = await app.request('/profile/live', {
        method: 'POST',
        headers: { Authorization: `Bearer ${validJwt}` },
      })
      assert.equal(live503.status, 503)
    } finally {
      jwksServer.closeAllConnections?.()
      await new Promise<void>((resolve) => jwksServer.close(() => resolve()))
    }
  })

  it('rejects empty database URL in createDb and installs pool error handlers', () => {
    assert.throws(() => createDb(''), /NEON_DATABASE_URL is required/)
    const db = createDb('postgres://postgres@localhost:5432/adamant_test', {
      maxConnections: 2,
      connectionTimeoutMs: 500,
      queryTimeoutMs: 500,
    })
    assert.ok(db)
  })
})
