import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { createAuthMiddleware } from '../../server/api/middleware/auth.ts'
import { clientKeyForAddress, createRateLimit } from '../../server/api/middleware/rateLimit.ts'
import { createRunsRoute } from '../../server/api/routes/runs.ts'
import { createSecurityRoute } from '../../server/api/routes/security.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { SECURITY_MAX_ATTEMPTS } from '../../server/worker/index.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const USER_TWO = '00000000-0000-4000-8000-000000000002'
const REPO_ID = '00000000-0000-4000-8000-000000000010'

describe('E10 US-10 — Abuse, rate, retry, payload & cancellation limits', () => {
  it('throttles POST /runs and POST /runs/:id/resume floods with 429 while leaving /stop unblocked for cancellation', async () => {
    const store = createMemoryRunApiStore()
    const auth = createAuthMiddleware({
      authenticate: async (tok) => {
        if (tok === 'tok') return { sessionId: 's', userId: USER }
        if (tok === 'tok2') return { sessionId: 's2', userId: USER_TWO }
        return null
      },
    })
    const app = new Hono()
    app.route('/runs', createRunsRoute(store, auth))

    let lastRunId = ''
    for (let i = 0; i < 10; i++) {
      const res = await app.request('/runs', {
        method: 'POST',
        headers: { ADAMANT_SESSION: 'tok', 'idempotency-key': `burst-${i}` },
        body: JSON.stringify({ repositoryId: REPO_ID, sourceSha: 'a'.repeat(40) }),
      })
      assert.equal(res.status, 202)
      const json = (await res.json()) as { run: { id: string } }
      lastRunId = json.run.id
    }

    // 11th run start in the same burst fails closed with 429 + Retry-After + no-store.
    const throttledStart = await app.request('/runs', {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok', 'idempotency-key': 'burst-over' },
      body: JSON.stringify({ repositoryId: REPO_ID, sourceSha: 'a'.repeat(40) }),
    })
    assert.equal(throttledStart.status, 429)
    assert.ok(Number(throttledStart.headers.get('retry-after')) >= 1)
    assert.equal(throttledStart.headers.get('cache-control'), 'no-store')

    // Cancellation (/stop) MUST always remain available even when run-start quota is exhausted.
    const stopRes = await app.request(`/runs/${lastRunId}/stop`, {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok' },
      body: JSON.stringify({ reason: 'emergency abort during flood' }),
    })
    assert.equal(stopRes.status, 200)
    const stoppedJson = (await stopRes.json()) as { stopped: boolean }
    assert.equal(stoppedJson.stopped, true)

    // Oversized run creation payload (> 16 KB) from a non-throttled user is rejected unread (413).
    const oversizedRes = await app.request('/runs', {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok2', 'idempotency-key': 'huge' },
      body: JSON.stringify({
        repositoryId: REPO_ID,
        sourceSha: 'a'.repeat(40),
        padding: 'x'.repeat(20_000),
      }),
    })
    assert.equal(oversizedRes.status, 413)

    // Exhaust resume burst (10).
    for (let i = 0; i < 10; i++) {
      const res = await app.request(`/runs/${lastRunId}/resume`, {
        method: 'POST',
        headers: { ADAMANT_SESSION: 'tok' },
      })
      assert.equal(res.status, 200)
    }
    const throttledResume = await app.request(`/runs/${lastRunId}/resume`, {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok' },
    })
    assert.equal(throttledResume.status, 429)
  })

  it('throttles repeated POST /repositories/:id/vulnerabilities/scan abuse per user and repository', async () => {
    let scans = 0
    const auth = createAuthMiddleware({
      authenticate: async (tok) => (tok === 'tok' ? { sessionId: 's', userId: USER } : null),
    })
    const app = new Hono()
    app.use('*', auth)
    app.route(
      '/',
      createSecurityRoute({
        db: {} as never,
        findRepository: async () => ({ id: REPO_ID, defaultBranch: 'main' }),
        requestScan: async () => {
          scans += 1
        },
      }),
    )

    for (let i = 0; i < 6; i++) {
      const res = await app.request(`/repositories/${REPO_ID}/vulnerabilities/scan`, {
        method: 'POST',
        headers: { ADAMANT_SESSION: 'tok' },
      })
      assert.equal(res.status, 202)
    }
    const throttled = await app.request(`/repositories/${REPO_ID}/vulnerabilities/scan`, {
      method: 'POST',
      headers: { ADAMANT_SESSION: 'tok' },
    })
    assert.equal(throttled.status, 429)
    assert.equal(scans, 6)
  })

  it('normalizes IPv6 /64 prefixes, bounds client tracking map via LRU eviction, and enforces repair retry bounds', async () => {
    assert.equal(
      clientKeyForAddress('2001:db8:abcd:0012:1:2:3:4'),
      clientKeyForAddress('2001:db8:abcd:0012:ffff::9999'),
    )
    assert.equal(clientKeyForAddress('::ffff:192.0.2.5'), '192.0.2.5')

    const now = 0
    const app = new Hono()
    app.use(
      '*',
      createRateLimit({
        burst: 1,
        perMinute: 60,
        maxClients: 2,
        now: () => now,
        clientKey: (c) => c.req.header('x-client') ?? 'anon',
      }),
    )
    app.post('/', (c) => c.json({ ok: true }))

    assert.equal(
      (await app.request('/', { method: 'POST', headers: { 'x-client': 'c1' } })).status,
      200,
    )
    assert.equal(
      (await app.request('/', { method: 'POST', headers: { 'x-client': 'c2' } })).status,
      200,
    )
    // Adding c3 evicts c1 cleanly without unbounded memory growth.
    assert.equal(
      (await app.request('/', { method: 'POST', headers: { 'x-client': 'c3' } })).status,
      200,
    )
    assert.equal(
      (await app.request('/', { method: 'POST', headers: { 'x-client': 'c1' } })).status,
      200,
    )
    assert.equal(SECURITY_MAX_ATTEMPTS, 2)
  })
})
