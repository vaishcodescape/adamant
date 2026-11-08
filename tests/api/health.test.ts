import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Db } from '../../server/db/client.ts'
import { createHealthCheck } from '../../server/api/services/health.ts'
import { createServerApp } from '../../server/api/server.ts'
import { createActivityService } from '../../server/api/services/activityService.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'

describe('health check', () => {
  const app = (execute: () => Promise<unknown>) => {
    const activityService = createActivityService({})
    return createServerApp(createMemoryRunApiStore({ activity: activityService }), {
      database: { execute } as unknown as Db,
      activityService,
      oauthConfig: {},
      authenticate: async () => null,
    })
  }

  it('is ok while the database answers', async () => {
    const response = await app(async () => [{ '?column?': 1 }]).request('/health')
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok' })
  })

  it('reports 503 without details when the database does not answer', async () => {
    const response = await app(async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2')
    }).request('/health')
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { status: 'unavailable', database: 'unreachable' })
  })

  it('counts a hung database as down', async () => {
    const healthy = createHealthCheck(() => new Promise(() => {}), { timeoutMs: 5 })
    assert.equal(await healthy(), false)
  })

  it('asks the database once per interval, however many callers there are', async () => {
    let pings = 0
    let clock = 0
    const healthy = createHealthCheck(
      async () => {
        pings += 1
      },
      { cacheMs: 100, now: () => clock },
    )

    await Promise.all([healthy(), healthy(), healthy()])
    clock = 99
    await healthy()
    assert.equal(pings, 1)

    clock = 100
    await healthy()
    assert.equal(pings, 2)
  })
})
