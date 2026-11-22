import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does; the writer never touches disk.
seedLocalSettings({}, { setLocalSetting: async () => {} })
const hiddenHeals = await import(`${SRC}/stores/heals/hidden-heals-store.ts`)
const { useHiddenHealsStore, MAX_HIDDEN_HEALS, addHidden, withoutHidden } = hiddenHeals

beforeEach(() => {
  useHiddenHealsStore.setState({ hidden: [] })
})

const heals = {
  a: { status: 'succeeded' },
  b: { status: 'succeeded' },
  c: { status: 'running' },
  d: { status: 'awaiting_hitl' },
}

describe('hidden heals', () => {
  it('drops the cleared heals and keeps the order of the rest', () => {
    const hidden = [
      { runId: 'b', status: 'succeeded' },
      { runId: 'd', status: 'awaiting_hitl' },
    ]
    assert.deepEqual(withoutHidden(['a', 'b', 'c', 'd'], heals, hidden), ['a', 'c'])
    const order = ['a', 'b']
    assert.equal(withoutHidden(order, heals, []), order)
  })

  it('shows a cleared heal again once its status moves on', () => {
    // Cleared while it ran; it now waits on the person, so it must not stay hidden.
    const hidden = [{ runId: 'd', status: 'running' }]
    assert.deepEqual(withoutHidden(['a', 'd'], heals, hidden), ['a', 'd'])
  })

  it('remembers a heal once, as the newest, with its latest status', () => {
    assert.deepEqual(
      addHidden(
        [
          { runId: 'a', status: 'running' },
          { runId: 'b', status: 'failed' },
        ],
        'a',
        'succeeded',
      ),
      [
        { runId: 'b', status: 'failed' },
        { runId: 'a', status: 'succeeded' },
      ],
    )
    assert.deepEqual(addHidden([], 'a', 'failed'), [{ runId: 'a', status: 'failed' }])
  })

  it('forgets the oldest past the cap', () => {
    const full = Array.from({ length: MAX_HIDDEN_HEALS }, (_, index) => ({
      runId: `run-${String(index)}`,
      status: 'succeeded',
    }))
    const next = addHidden(full, 'new', 'failed')
    assert.equal(next.length, MAX_HIDDEN_HEALS)
    assert.equal(next[0]?.runId, 'run-1')
    assert.equal(next.at(-1)?.runId, 'new')
  })

  it('hides a heal through the store, once', () => {
    useHiddenHealsStore.getState().hide('r1', 'running')
    useHiddenHealsStore.getState().hide('r1', 'succeeded')
    assert.deepEqual(useHiddenHealsStore.getState().hidden, [{ runId: 'r1', status: 'succeeded' }])
  })
})
