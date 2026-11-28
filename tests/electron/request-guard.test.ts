import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dropUnknownProviders } from '../../apps/desktop/src/main/heal-catalog.mts'
import { createRequestGuard } from '../../apps/desktop/src/main/request-guard.mts'
import { createActivityBatcher } from '../../apps/desktop/src/renderer/lib/activity-batcher.ts'

const outage = new Error('down')
const isOutage = (error: unknown) => error === outage

describe('request guard', () => {
  it('sends identical reads in flight once', async () => {
    const guard = createRequestGuard()
    let sent = 0
    let finish: (value: string) => void = () => {}
    const send = () => {
      sent++
      return new Promise<string>((resolve) => (finish = resolve))
    }
    const all = Array.from({ length: 50 }, () => guard.run('GET /runs', send, isOutage))
    await new Promise((resolve) => setTimeout(resolve, 1))
    finish('ok')
    assert.deepEqual(new Set(await Promise.all(all)), new Set(['ok']))
    assert.equal(sent, 1)
    // Nothing is cached once it finished.
    await guard.run('GET /runs', async () => 'again', isOutage)
  })

  it('never shares writes', async () => {
    const guard = createRequestGuard()
    let sent = 0
    await Promise.all([1, 2, 3].map(() => guard.run(null, async () => ++sent, isOutage)))
    assert.equal(sent, 3)
  })

  it('caps requests in flight', async () => {
    const guard = createRequestGuard({ maxConcurrent: 2 })
    let active = 0
    let peak = 0
    const work = async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active--
    }
    await Promise.all(Array.from({ length: 8 }, (_, i) => guard.run(`k${i}`, work, isOutage)))
    assert.equal(peak, 2)
  })

  it('fails reads fast after an outage, with a growing wait, until the server answers', async () => {
    let clock = 0
    const guard = createRequestGuard({
      baseCooldownMs: 1000,
      maxCooldownMs: 4000,
      now: () => clock,
    })
    let sent = 0
    const down = async () => {
      sent++
      throw outage
    }
    await assert.rejects(guard.run('a', down, isOutage), outage)
    // Cooling down: other reads are refused without being sent.
    await assert.rejects(guard.run('b', down, isOutage), outage)
    assert.equal(sent, 1)
    clock = 1000
    await assert.rejects(guard.run('a', down, isOutage), outage)
    assert.equal(sent, 2)
    clock = 2500 // second failure doubled the wait to 2000
    await assert.rejects(guard.run('a', down, isOutage), outage)
    assert.equal(sent, 2)
    clock = 3000
    assert.equal(await guard.run('a', async () => 'up', isOutage), 'up')
    // Back up: no wait left.
    assert.equal(await guard.run('b', async () => 'fine', isOutage), 'fine')
  })

  it('does not treat an error reply as an outage', async () => {
    const guard = createRequestGuard()
    await assert.rejects(guard.run('a', async () => Promise.reject(new Error('404')), isOutage))
    assert.equal(await guard.run('b', async () => 'ok', isOutage), 'ok')
  })

  it('skips reads already waiting when an outage starts and lets a write through', async () => {
    const guard = createRequestGuard({ maxConcurrent: 1, now: () => 0 })
    const first = guard.run('first', async () => Promise.reject(outage), isOutage)
    let sent = 0
    const read = async () => ++sent
    const queued = guard.run('queued', read, isOutage)
    const shared = guard.run('queued', read, isOutage)
    const rejected = Promise.all([first, queued, shared].map((p) => assert.rejects(p, outage)))
    const write = guard.run(null, async () => 'saved', isOutage)

    await rejected
    assert.equal(sent, 0)
    assert.equal(await write, 'saved')
    assert.equal(await guard.run('queued', read, isOutage), 1)
  })
})

describe('activity batcher', () => {
  it('turns a burst of events into one refresh naming each run once', async () => {
    const flushes: string[][] = []
    const batcher = createActivityBatcher((ids) => flushes.push([...ids].sort()), 5)
    for (let i = 0; i < 500; i++) batcher.note(i % 2 === 0 ? 'run-a' : 'run-b')
    batcher.note(null)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(flushes, [['run-a', 'run-b']])
    batcher.note('run-c')
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(flushes.length, 2)
  })

  it('drops pending work when cancelled', async () => {
    let flushed = 0
    const batcher = createActivityBatcher(() => flushed++, 5)
    batcher.note('x')
    batcher.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(flushed, 0)
  })
})

describe('model catalog from a newer server', () => {
  it('leaves out providers this build does not know and keeps the rest', () => {
    const body = [{ provider: 'claude' }, { provider: 'futuristic' }, { provider: 'openrouter' }]
    assert.deepEqual(dropUnknownProviders(body), [
      { provider: 'claude' },
      { provider: 'openrouter' },
    ])
    assert.equal(dropUnknownProviders('nope'), 'nope')
  })
})
