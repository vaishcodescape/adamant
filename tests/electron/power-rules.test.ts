import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createSleepBlocker,
  MEMORY_WARN_INTERVAL_MS,
  memoryWarnings,
  parseGpuPreference,
  RENDERER_MEMORY_WARN_KB,
  type PowerSaveBlockerApi,
} from '../../apps/desktop/src/main/power-rules.mts'

function fakePower() {
  const started = new Set<number>()
  let next = 1
  const calls: string[] = []
  const power: PowerSaveBlockerApi = {
    start: () => {
      const id = next++
      started.add(id)
      calls.push(`start ${String(id)}`)
      return id
    },
    stop: (id) => {
      started.delete(id)
      calls.push(`stop ${String(id)}`)
    },
    isStarted: (id) => started.has(id),
  }
  return { power, calls, started }
}

describe('sleep blocker', () => {
  it('holds one assertion while any window wants it, and lets go when none does', () => {
    const { power, calls } = fakePower()
    const blocker = createSleepBlocker(power)
    blocker.set(1, true)
    blocker.set(2, true)
    blocker.set(1, false)
    assert.equal(blocker.held, true)
    blocker.set(2, false)
    assert.equal(blocker.held, false)
    assert.deepEqual(calls, ['start 1', 'stop 1'])
  })

  it('lets go for a window that went away, which can no longer say so itself', () => {
    const { power, started } = fakePower()
    const blocker = createSleepBlocker(power)
    blocker.set(7, true)
    blocker.release(7)
    assert.equal(started.size, 0)
    blocker.release(7)
    assert.equal(blocker.held, false)
  })

  it('takes the assertion again if the OS dropped it, and releases everything on quit', () => {
    const { power, started, calls } = fakePower()
    const blocker = createSleepBlocker(power)
    blocker.set(1, true)
    started.clear()
    blocker.set(2, true)
    assert.deepEqual(calls, ['start 1', 'start 2'])
    blocker.releaseAll()
    assert.equal(blocker.held, false)
  })
})

describe('renderer memory warnings', () => {
  const high = {
    pid: 10,
    workingSetKb: RENDERER_MEMORY_WARN_KB + 1,
    peakWorkingSetKb: RENDERER_MEMORY_WARN_KB + 5,
  }
  const low = { pid: 11, workingSetKb: 200_000, peakWorkingSetKb: 300_000 }

  it('warns about a renderer near the heap ceiling, at most once an hour', () => {
    const first = memoryWarnings([high, low], new Map(), 0)
    assert.deepEqual(
      first.warn.map((r) => r.pid),
      [10],
    )
    const soon = memoryWarnings([high], first.next, MEMORY_WARN_INTERVAL_MS - 1)
    assert.deepEqual(soon.warn, [])
    const later = memoryWarnings([high], soon.next, MEMORY_WARN_INTERVAL_MS)
    assert.deepEqual(
      later.warn.map((r) => r.pid),
      [10],
    )
  })

  it('forgets renderers that no longer exist', () => {
    const { next } = memoryWarnings([high], new Map(), 0)
    assert.equal(memoryWarnings([low], next, 1).next.has(10), false)
  })
})

describe('GPU preference', () => {
  it('keeps the GPU on unless it was saved off, whatever the file holds', () => {
    assert.equal(parseGpuPreference(null), true)
    assert.equal(parseGpuPreference('not json'), true)
    assert.equal(parseGpuPreference('{"hardwareAcceleration":true}'), true)
    assert.equal(parseGpuPreference('{"hardwareAcceleration":"no"}'), true)
    assert.equal(parseGpuPreference('{"hardwareAcceleration":false}'), false)
  })
})
