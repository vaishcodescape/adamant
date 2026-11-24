import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Hono } from 'hono'
import { installErrorHandlers } from '../../server/api/errors.ts'
import { createSingleFlight } from '../../server/api/services/singleFlight.ts'

describe('single flight', () => {
  it('shares one run among identical callers and forgets it afterwards', async () => {
    const once = createSingleFlight()
    let runs = 0
    const work = async () => {
      runs++
      await new Promise((resolve) => setTimeout(resolve, 5))
      return runs
    }
    const first = await Promise.all([once('u1', work), once('u1', work), once('u1', work)])
    assert.deepEqual(first, [1, 1, 1])
    assert.equal(await once('u1', work), 2)
    // Another key is its own work.
    const before = runs
    await Promise.all([once('x', work), once('y', work)])
    assert.equal(runs, before + 2)
  })

  it('lets a failure reach every waiter, then tries again', async () => {
    const once = createSingleFlight()
    const fail = async () => {
      throw new Error('boom')
    }
    await Promise.all([
      assert.rejects(once('k', fail), /boom/),
      assert.rejects(once('k', fail), /boom/),
    ])
    assert.equal(await once('k', async () => 'ok'), 'ok')
  })
})

describe('a busy database', () => {
  it('answers 503 with Retry-After, not a 500', async () => {
    const app = new Hono()
    installErrorHandlers(app)
    app.get('/busy', () => {
      throw new Error('timeout exceeded when trying to connect')
    })
    app.get('/bug', () => {
      throw new Error('undefined is not a function')
    })
    const originalError = console.error
    console.error = () => {}
    try {
      const busy = await app.request('/busy')
      assert.equal(busy.status, 503)
      assert.equal(busy.headers.get('Retry-After'), '5')
      assert.equal(((await busy.json()) as { code: string }).code, 'unavailable')
      assert.equal((await app.request('/bug')).status, 500)
    } finally {
      console.error = originalError
    }
  })
})
