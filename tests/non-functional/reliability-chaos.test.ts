import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createServerApp } from '../../server/api/server.ts'
import { SessionTextRedactor } from '../../server/orchestrator/session-redactor.ts'
import { FencedWorkerError } from '../../server/worker/runs.ts'
import { startHeartbeat } from '../../server/worker/heartbeat.ts'
import type { Db } from '../../server/db/client.ts'

describe('NFR Reliability & Chaos Recovery', () => {
  it('fails closed with 503 when database is unavailable and preserves /health', async () => {
    const app = createServerApp(undefined, {
      authenticate: async () => ({ sessionId: 's1', userId: 'u1' }),
    })

    const health = await app.request('/health')
    assert.equal(health.status, 200)

    const unavailable = await app.request('/github/install', {
      headers: { ADAMANT_SESSION: 'ok' },
    })
    assert.equal(unavailable.status, 503)
    const text = await unavailable.text()
    assert.doesNotMatch(text, /postgres:\/\/|ECONNREFUSED/)
  })

  it('recovers lease heartbeat from intermittent DB chaos without aborting, and fences when window exhausted', async () => {
    let attempts = 0
    const flakyDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              attempts += 1
              if (attempts === 1) throw new Error('ECONNRESET transient')
              return [{ id: 'run-chaos-1' }]
            },
          }),
        }),
      }),
    } as unknown as Db

    const ac = new AbortController()
    const hb = startHeartbeat(
      flakyDb,
      {
        runId: 'run-chaos-1',
        workerId: 'w-1',
        leaseToken: 'tok-3',
        leaseGeneration: 3,
        leasedUntil: new Date(Date.now() + 60_000),
      },
      ac,
      {
        intervalMs: 60_000,
        retryDelaysMs: [10, 20],
        sleep: async () => {},
      },
    )

    assert.equal(await hb.renewOnce(), true)
    assert.equal(attempts, 2)
    assert.equal(ac.signal.aborted, false)
    await hb.stop()

    // Chaos mode: permanent DB blackout forces clean FencedWorkerError abort
    let clock = 0
    const downDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              clock += 45_000
              throw new Error('database unavailable')
            },
          }),
        }),
      }),
    } as unknown as Db

    const acDown = new AbortController()
    const hbDown = startHeartbeat(
      downDb,
      {
        runId: 'run-chaos-2',
        workerId: 'w-1',
        leaseToken: 'tok-4',
        leaseGeneration: 4,
        leasedUntil: new Date(Date.now() + 60_000),
      },
      acDown,
      {
        intervalMs: 60_000,
        maxFailureWindowMs: 60_000,
        retryDelaysMs: [5],
        now: () => new Date(clock),
        sleep: async () => {},
      },
    )

    assert.equal(await hbDown.renewOnce(), false)
    assert.equal(acDown.signal.aborted, true)
    assert.ok(acDown.signal.reason instanceof FencedWorkerError)
    await hbDown.stop()
  })

  it('caps streaming SessionTextRedactor buffer under pathological single-chunk flood', () => {
    const redactor = new SessionTextRedactor()
    assert.throws(() => redactor.push('x'.repeat(64_001)), /exceeds limit/)
  })
})
