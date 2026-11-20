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

describe('hidden heals', () => {
  it('drops the cleared heals and keeps the order of the rest', () => {
    assert.deepEqual(withoutHidden(['a', 'b', 'c', 'd'], ['b', 'd']), ['a', 'c'])
    const order = ['a', 'b']
    assert.equal(withoutHidden(order, []), order)
  })

  it('remembers a heal once, as the newest', () => {
    assert.deepEqual(addHidden(['a', 'b'], 'a'), ['b', 'a'])
    assert.deepEqual(addHidden([], 'a'), ['a'])
  })

  it('forgets the oldest past the cap', () => {
    const full = Array.from({ length: MAX_HIDDEN_HEALS }, (_, index) => `run-${String(index)}`)
    const next = addHidden(full, 'new')
    assert.equal(next.length, MAX_HIDDEN_HEALS)
    assert.equal(next[0], 'run-1')
    assert.equal(next.at(-1), 'new')
  })

  it('hides a heal through the store, once', () => {
    useHiddenHealsStore.getState().hide('r1')
    useHiddenHealsStore.getState().hide('r1')
    assert.deepEqual(useHiddenHealsStore.getState().hidden, ['r1'])
  })
})
