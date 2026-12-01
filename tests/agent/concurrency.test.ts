import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mapLimit } from '../../server/shared/concurrency.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('mapLimit', () => {
  it('keeps the input order whatever order the calls finish in', async () => {
    const results = await mapLimit([30, 5, 20, 1], 4, async (ms, index) => {
      await wait(ms)
      return index
    })
    assert.deepEqual(results, [0, 1, 2, 3])
  })

  it('never has more than `limit` calls in flight, and a slow call holds only its own lane', async () => {
    let running = 0
    let peak = 0
    const started: number[] = []
    await mapLimit([50, 1, 1, 1, 1], 2, async (ms, index) => {
      started.push(index)
      running += 1
      peak = Math.max(peak, running)
      await wait(ms)
      running -= 1
    })
    assert.equal(peak, 2)
    // Items 1–4 all ran in the second lane while item 0 was still in the first.
    assert.deepEqual(started, [0, 1, 2, 3, 4])
  })

  it('returns an empty list for no items and treats a bad limit as one lane', async () => {
    assert.deepEqual(await mapLimit([], 4, async () => 1), [])
    let running = 0
    let peak = 0
    await mapLimit([1, 2, 3], 0, async () => {
      running += 1
      peak = Math.max(peak, running)
      await wait(1)
      running -= 1
    })
    assert.equal(peak, 1)
  })

  it('stops starting items after a failure, waits for the running ones, and throws the first error', async () => {
    const started: number[] = []
    let finished = 0
    await assert.rejects(
      mapLimit([0, 1, 2, 3, 4, 5], 2, async (_item, index) => {
        started.push(index)
        if (index === 1) throw new Error('boom')
        await wait(10)
        finished += 1
      }),
      /boom/,
    )
    assert.deepEqual(started, [0, 1])
    assert.equal(finished, 1)
  })
})
