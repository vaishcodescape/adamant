/**
 * Tests for the Electron main-process auth service (electron/main/src/auth.ts).
 *
 * These tests exercise the pure logic of auth.ts without an Electron runtime:
 * safeStorage and shell are stubbed via the injectable dependencies exposed by
 * the test-only helpers at the bottom of auth.ts (overrideForTest).
 *
 * Session tokens never appear in assertions — tests only inspect AuthUser
 * shapes, state transitions, and the URLs/methods of outbound fetch calls.
 */

import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'

// ---------------------------------------------------------------------------
// Lightweight stubs for the parts of auth.ts that touch the OS.
// auth.ts exports test-only setters when NODE_ENV === 'test'.
// ---------------------------------------------------------------------------
import {
  _testOverride,
  getCurrentUser,
  loadStoredToken,
  login,
  logout,
} from '../../electron/main/src/auth.ts'

// A minimal AuthUser the fake /auth/me returns.
const FAKE_USER = {
  id: 'user-1',
  username: 'github_octocat',
  email: 'octocat@example.com',
  providers: ['github'] as const,
}

// Helpers -----------------------------------------------------------------

type FetchCall = { url: string; init: RequestInit }

/**
 * Builds a fake `fetch` that maps URL → response handler. Any URL not in the
 * map throws so tests fail loudly on unexpected calls.
 */
function fakeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: FetchCall[] = []
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init: init ?? {} })
    const handler = routes[url]
    if (!handler) throw new Error(`Unexpected fetch to ${url}`)
    return handler()
  }
  return { fetch: fn as typeof globalThis.fetch, calls }
}

function meRoute(user = FAKE_USER) {
  return () => Response.json({ user })
}

function startRoute(overrides: Record<string, unknown> = {}) {
  return () =>
    Response.json({
      loginId: 'login-id-1',
      pollSecret: 'poll-secret-1',
      userCode: 'BCDF-GHJK',
      beginPath: '/auth/github/cli/begin?login=login-id-1',
      ...overrides,
    })
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('auth.ts — loadStoredToken', () => {
  beforeEach(() => {
    // Reset to a clean state with no token.
    _testOverride({ token: null, safeStorageAvailable: true })
  })

  it('returns null when no token is stored', () => {
    assert.equal(loadStoredToken(), null)
  })

  it('returns the token set by storeToken (via login flow)', async () => {
    const { fetch, calls } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () => Response.json({ token: 'tok-abc' }),
      'http://localhost:8787/auth/me': meRoute(),
    })
    _testOverride({ fetch, safeStorageAvailable: true, shellOpenExternal: async () => {} })

    const p = login(() => {})
    // Advance the poll: the test override skips real timers.
    await p

    assert.equal(loadStoredToken(), 'tok-abc')
    void calls // used only to confirm fetch was called
  })
})

describe('auth.ts — getCurrentUser', () => {
  beforeEach(() => {
    _testOverride({ token: null, safeStorageAvailable: true })
  })

  it('returns null when no token is stored', async () => {
    _testOverride({ fetch: fakeFetch({}).fetch, safeStorageAvailable: true })
    assert.equal(await getCurrentUser(), null)
  })

  it('returns AuthUser when the stored token is valid', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/me': meRoute(),
    })
    _testOverride({ token: 'valid-token', fetch, safeStorageAvailable: true })

    const user = await getCurrentUser()
    assert.deepEqual(user, FAKE_USER)
  })

  it('returns null and clears token on 401', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/me': () => new Response('Unauthorized', { status: 401 }),
    })
    _testOverride({ token: 'expired-token', fetch, safeStorageAvailable: true })

    const user = await getCurrentUser()
    assert.equal(user, null)
    // Token must be cleared so the next call short-circuits without a fetch.
    assert.equal(loadStoredToken(), null)
  })

  it('returns null without clearing the token on 503 (database unavailable)', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/me': () => new Response('Service Unavailable', { status: 503 }),
    })
    _testOverride({ token: 'valid-token', fetch, safeStorageAvailable: true })

    const user = await getCurrentUser()
    assert.equal(user, null)
    // Token must NOT be cleared — a temporary outage is not a sign-out.
    assert.equal(loadStoredToken(), 'valid-token')
  })

  it('returns null on network failure without clearing the token', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/me': () => {
        throw new Error('ECONNREFUSED')
      },
    })
    _testOverride({ token: 'valid-token', fetch, safeStorageAvailable: true })

    const user = await getCurrentUser()
    assert.equal(user, null)
    assert.equal(loadStoredToken(), 'valid-token')
  })
})

describe('auth.ts — logout', () => {
  it('clears the token and calls POST /auth/logout', async () => {
    const calls: FetchCall[] = []
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/logout': () => {
        return Response.json({ message: 'Logged out successfully' })
      },
    })
    // Wrap to record calls.
    const wrappedFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push({ url, init: init ?? {} })
      return fetch(input, init)
    }
    _testOverride({ token: 'valid-token', fetch: wrappedFetch, safeStorageAvailable: true })

    await logout()

    assert.equal(loadStoredToken(), null)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, 'http://localhost:8787/auth/logout')
    assert.equal(
      (calls[0]?.init.headers as Record<string, string>)?.['Authorization'],
      'Bearer valid-token',
    )
  })

  it('clears the local token even when the revocation request fails', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/logout': () => {
        throw new Error('ECONNREFUSED')
      },
    })
    _testOverride({ token: 'valid-token', fetch, safeStorageAvailable: true })

    // Must not throw.
    await logout()
    assert.equal(loadStoredToken(), null)
  })

  it('is a no-op when no token is stored', async () => {
    _testOverride({ token: null, fetch: fakeFetch({}).fetch, safeStorageAvailable: true })
    await logout() // must not throw
    assert.equal(loadStoredToken(), null)
  })
})

describe('auth.ts — login', () => {
  beforeEach(() => {
    _testOverride({ token: null, safeStorageAvailable: true })
  })

  it('resolves with AuthUser on a successful CLI device-flow', async () => {
    let pollCount = 0
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () => {
        pollCount++
        // Return pending on the first poll, ready on the second.
        if (pollCount < 2)
          return new Response(JSON.stringify({ status: 'pending' }), { status: 202 })
        return Response.json({ token: 'minted-token' })
      },
      'http://localhost:8787/auth/me': meRoute(),
    })
    const opened: string[] = []
    _testOverride({
      fetch,
      safeStorageAvailable: true,
      shellOpenExternal: async (url: string) => void opened.push(url),
      // Zero poll delay so the test does not wait 2 s per iteration.
      pollIntervalMs: 0,
    })

    const progressEvents: string[] = []
    const user = await login((p) => progressEvents.push(p.userCode))

    assert.deepEqual(user, FAKE_USER)
    assert.deepEqual(progressEvents, ['BCDF-GHJK'])
    assert.ok(opened[0]?.startsWith('http://localhost:8787/auth/github/cli/begin'))
    assert.equal(loadStoredToken(), 'minted-token')
  })

  it('delivers the userCode to the onProgress callback before opening the browser', async () => {
    const order: string[] = []
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () => Response.json({ token: 'tok' }),
      'http://localhost:8787/auth/me': meRoute(),
    })
    _testOverride({
      fetch,
      safeStorageAvailable: true,
      shellOpenExternal: async () => void order.push('browser'),
      pollIntervalMs: 0,
    })

    await login((p) => {
      order.push(`code:${p.userCode}`)
    })

    // The code must arrive before the browser opens.
    assert.equal(order[0], 'code:BCDF-GHJK')
    assert.equal(order[1], 'browser')
  })

  it('throws when cancelled before the first poll', async () => {
    // The poll route is registered but never actually confirmed — the cancel
    // flag is set after the start, so the loop exits at the post-sleep check.
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      // Provide a pending response so the fetch succeeds — cancel() is the
      // mechanism that stops the loop, not a network error.
      'http://localhost:8787/auth/github/cli/token': () =>
        new Response(JSON.stringify({ status: 'pending' }), { status: 202 }),
    })
    _testOverride({
      fetch,
      safeStorageAvailable: true,
      shellOpenExternal: async () => {},
      pollIntervalMs: 0,
    })

    let capturedCancel: (() => void) | undefined
    const p = login((prog) => {
      capturedCancel = prog.cancel
      // Cancel synchronously right after receiving the progress event,
      // before the first poll iteration runs.
      prog.cancel()
    })
    void capturedCancel // used

    await assert.rejects(p, /cancelled/)
  })

  it('throws on 403 (user refused in browser)', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () =>
        new Response('Forbidden', { status: 403 }),
    })
    _testOverride({
      fetch,
      safeStorageAvailable: true,
      shellOpenExternal: async () => {},
      pollIntervalMs: 0,
    })

    await assert.rejects(
      login(() => {}),
      /cancelled or refused/,
    )
  })

  it('throws on 404 (login expired)', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () =>
        new Response('Not Found', { status: 404 }),
    })
    _testOverride({
      fetch,
      safeStorageAvailable: true,
      shellOpenExternal: async () => {},
      pollIntervalMs: 0,
    })

    await assert.rejects(
      login(() => {}),
      /expired/,
    )
  })

  it('throws when /cli/start returns a non-ok status', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': () =>
        Response.json({ error: 'Too many sign-ins' }, { status: 503 }),
    })
    _testOverride({ fetch, safeStorageAvailable: true, shellOpenExternal: async () => {} })

    await assert.rejects(
      login(() => {}),
      /Too many sign-ins/,
    )
  })

  it('throws when safeStorage encryption is unavailable', async () => {
    const { fetch } = fakeFetch({
      'http://localhost:8787/auth/github/cli/start': startRoute(),
      'http://localhost:8787/auth/github/cli/token': () => Response.json({ token: 'tok' }),
      'http://localhost:8787/auth/me': meRoute(),
    })
    _testOverride({
      fetch,
      safeStorageAvailable: false,
      shellOpenExternal: async () => {},
      pollIntervalMs: 0,
    })

    await assert.rejects(
      login(() => {}),
      /Secure credential storage is not available/,
    )
  })
})
