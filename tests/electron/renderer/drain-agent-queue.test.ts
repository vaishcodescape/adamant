import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const { drainAgentQueue } =
  await import('../../../apps/desktop/src/renderer/stores/composer/drain-agent-queue.ts')

type DrainQueuedMessage = { id: string; text: string; mode: 'agent' }
type TurnState = 'none' | 'running' | 'succeeded' | 'failed' | 'cancelled'

const message = (id: string, text: string): DrainQueuedMessage => ({
  id,
  text,
  mode: 'agent',
})

function turn(state: TurnState, messageId: string, extra: Record<string, unknown> = {}) {
  return {
    state,
    runId: state === 'none' ? null : 'run',
    messageId,
    summary: state === 'succeeded' ? 'done' : null,
    patch: null,
    error: state === 'failed' ? 'no' : null,
    steps: [],
    plan: null,
    ...extra,
  }
}

describe('drainAgentQueue', () => {
  it('starts the head, waits until it succeeds, then starts the next', async () => {
    const queue = [message('a', 'first'), message('b', 'second')]
    const started: string[] = []
    const polls = new Map<string, number>([
      ['a', 0],
      ['b', 0],
    ])
    await drainAgentQueue({
      getQueue: () => queue,
      isPaused: () => false,
      remove: (id) => {
        const index = queue.findIndex((item) => item.id === id)
        if (index >= 0) queue.splice(index, 1)
      },
      start: async (item) => {
        started.push(item.id)
        return turn('running', item.id)
      },
      get: async (id) => {
        const seen = (polls.get(id) ?? 0) + 1
        polls.set(id, seen)
        return seen >= 2 ? turn('succeeded', id) : turn('running', id)
      },
      onTurn: () => undefined,
      delay: async () => undefined,
      hold: () => undefined,
    })
    assert.deepEqual(started, ['a', 'b'])
    assert.deepEqual(queue, [])
  })

  it('leaves a failed prompt in the queue and stops', async () => {
    const queue = [message('a', 'first'), message('b', 'second')]
    await drainAgentQueue({
      getQueue: () => queue,
      isPaused: () => false,
      remove: (id) => {
        const index = queue.findIndex((item) => item.id === id)
        if (index >= 0) queue.splice(index, 1)
      },
      start: async (item) => turn('failed', item.id, { error: 'CLI missing' }),
      get: async () => turn('none', 'a'),
      onTurn: () => undefined,
      delay: async () => undefined,
      hold: () => undefined,
    })
    assert.deepEqual(
      queue.map((item) => item.id),
      ['a', 'b'],
    )
  })

  it('does not start while the chat is paused', async () => {
    let started = 0
    await drainAgentQueue({
      getQueue: () => [message('a', 'first')],
      isPaused: () => true,
      remove: () => undefined,
      start: async () => {
        started += 1
        return turn('running', 'a')
      },
      get: async () => turn('none', 'a'),
      onTurn: () => undefined,
      delay: async () => undefined,
      hold: () => undefined,
    })
    assert.equal(started, 0)
  })

  it('does not retry a start if the queue was paused while the folder was busy', async () => {
    let paused = false
    const started: string[] = []
    await drainAgentQueue({
      getQueue: () => [message('a', 'first')],
      isPaused: () => paused,
      remove: () => undefined,
      hold: () => assert.fail('the queue is already paused'),
      start: async (item) => {
        started.push(item.id)
        return started.length === 1 ? turn('running', 'other') : turn('succeeded', item.id)
      },
      get: async () => assert.fail('the queued turn has not started'),
      onTurn: () => undefined,
      delay: async () => {
        paused = true
      },
    })
    assert.deepEqual(started, ['a'])
  })

  it('retries with the current queue head after a busy-folder response', async () => {
    let queue = [message('a', 'first'), message('b', 'second')]
    const started: string[] = []
    const shown: Array<string | null> = []
    await drainAgentQueue({
      getQueue: () => queue,
      isPaused: () => false,
      remove: (id) => {
        queue = queue.filter((item) => item.id !== id)
      },
      hold: () => assert.fail('nothing failed'),
      start: async (item) => {
        started.push(item.text)
        return started.length === 1 ? turn('running', 'other') : turn('succeeded', item.id)
      },
      get: async () => assert.fail('there is no turn to poll'),
      onTurn: (turn) => shown.push(turn.messageId),
      delay: async () => {
        queue = [message('b', 'edited second')]
      },
    })
    assert.deepEqual(started, ['first', 'edited second'])
    assert.deepEqual(shown, ['b'])
  })

  it('preserves a manual pause when the active turn later fails', async () => {
    let paused = false
    const states: TurnState[] = []
    await drainAgentQueue({
      getQueue: () => [message('a', 'first')],
      isPaused: () => paused,
      remove: () => assert.fail('the failed prompt should remain queued'),
      hold: () => assert.fail('the manual pause should remain in effect'),
      start: async (item) => turn('running', item.id),
      get: async (id) => turn('failed', id),
      onTurn: (next) => states.push(next.state),
      delay: async () => {
        paused = true
      },
    })
    assert.deepEqual(states, ['running', 'failed'])
  })

  it('holds the queue as failed when the head fails', async () => {
    const holds: string[] = []
    await drainAgentQueue({
      getQueue: () => [message('a', 'first')],
      isPaused: () => false,
      remove: () => undefined,
      hold: (reason) => holds.push(reason),
      start: async (item) => turn('failed', item.id),
      get: async () => turn('none', 'a'),
      onTurn: () => undefined,
      delay: async () => undefined,
    })
    assert.deepEqual(holds, ['error'])
  })

  it('holds the queue as stopped when the head was stopped, instead of ending silently', async () => {
    // A head whose id is tied to a stopped run is answered with that run on every send; before,
    // the loop ended without holding, so nothing showed Resume and nothing behind it ever ran.
    const queue = [message('a', 'first'), message('b', 'second')]
    const holds: string[] = []
    await drainAgentQueue({
      getQueue: () => queue,
      isPaused: () => false,
      remove: () => assert.fail('a stopped prompt is not removed as if it succeeded'),
      hold: (reason) => holds.push(reason),
      start: async (item) => turn('cancelled', item.id),
      get: async () => turn('none', 'a'),
      onTurn: () => undefined,
      delay: async () => undefined,
    })
    assert.deepEqual(holds, ['stopped'])
    assert.deepEqual(
      queue.map((item) => item.id),
      ['a', 'b'],
    )
  })

  it('removes a succeeded prompt even after the queue was reordered while it ran', async () => {
    const queue = [message('a', 'first'), message('b', 'second')]
    const started: string[] = []
    await drainAgentQueue({
      getQueue: () => queue,
      isPaused: () => false,
      remove: (id) => {
        const index = queue.findIndex((item) => item.id === id)
        if (index >= 0) queue.splice(index, 1)
      },
      hold: () => assert.fail('nothing failed'),
      start: async (item) => {
        started.push(item.id)
        return turn('running', item.id)
      },
      get: async (id) => {
        // `b` is moved to the front while `a` runs.
        if (id === 'a' && queue[0]?.id === 'a') queue.reverse()
        return turn('succeeded', id)
      },
      onTurn: () => undefined,
      delay: async () => undefined,
    })
    assert.deepEqual(started, ['a', 'b'])
    assert.deepEqual(queue, [])
  })
})
