import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, describe, it } from 'node:test'
import autocannon from 'autocannon'
import { createServerApp } from '../../server/api/server.ts'
import { createActivityService } from '../../server/api/services/activityService.ts'

describe('NFR Performance & Load: API throughput and SSE fan-out', () => {
  const servers: Array<ReturnType<typeof createServer>> = []

  after(async () => {
    for (const s of servers) {
      s.closeAllConnections()
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  })

  it('sustains high-concurrency GET /health traffic with zero errors and sub-250ms p99 latency', async () => {
    const app = createServerApp(undefined, {
      authenticate: async () => null,
    })
    const server = createServer(async (req, res) => {
      const response = await app.request(req.url ?? '/health', { method: req.method ?? 'GET' })
      res.statusCode = response.status
      const ct = response.headers.get('content-type')
      if (ct) res.setHeader('content-type', ct)
      res.end(Buffer.from(await response.arrayBuffer()))
    })
    servers.push(server)

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    const result = await autocannon({
      url: `http://127.0.0.1:${String(port)}/health`,
      connections: 25,
      duration: 2,
      pipelining: 1,
    })

    assert.equal(result.errors, 0)
    assert.equal(result.non2xx, 0)
    assert.ok(
      result.requests.total > 50,
      `Expected >50 requests, got ${String(result.requests.total)}`,
    )
    assert.ok(result.latency.p99 < 250, `Expected p99 < 250ms, got ${String(result.latency.p99)}ms`)
  })

  it('fans out real-time ActivityService events across 200 concurrent subscribers with clean unsubscribe', () => {
    const activity = createActivityService({ maxInMemoryEvents: 250 })
    const receivedCounts = new Array<number>(200).fill(0)
    const unsubs: Array<() => void> = []

    const beforeHeap = process.memoryUsage().heapUsed
    for (let i = 0; i < 200; i++) {
      const idx = i
      unsubs.push(
        activity.subscribe(() => {
          receivedCounts[idx] = (receivedCounts[idx] ?? 0) + 1
        }),
      )
    }
    assert.equal(activity.subscriberCount(), 200)

    for (let e = 0; e < 25; e++) {
      activity.publish({
        id: `ev-${String(e)}`,
        type: 'run.status',
        timestamp: new Date().toISOString(),
        payload: { seq: e },
      })
    }

    for (const count of receivedCounts) {
      assert.equal(count, 25)
    }

    for (const unsub of unsubs) unsub()
    assert.equal(activity.subscriberCount(), 0)

    // Publishing after unsubscribe must not leak or deliver to detached listeners
    activity.publish({
      id: 'ev-after',
      type: 'run.status',
      timestamp: new Date().toISOString(),
      payload: {},
    })
    assert.equal(receivedCounts[0], 25)

    const deltaMb = (process.memoryUsage().heapUsed - beforeHeap) / (1024 * 1024)
    assert.ok(deltaMb < 50, `Unexpected heap spike during SSE fan-out: ${deltaMb.toFixed(1)} MB`)
  })
})
