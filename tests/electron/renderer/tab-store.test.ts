import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does; the writer is a spy, so nothing hits disk.
const writes: string[] = []
seedLocalSettings({}, { setLocalSetting: async (key: string) => void writes.push(key) })
const { useTabsStore, migrateTabsPersistedState, REPOSITORY_GROUP_OWNER } = await import(
  `${SRC}/stores/tabs/store.ts`
)
const { emptyTabStripLayout, flattenLayoutRefs } = await import(`${SRC}/stores/tabs/layout.ts`)

const heal = (id: string) => ({ kind: 'heal', id }) as const
const repo = (id: string) => ({ kind: 'repository', id }) as const
const strip = () =>
  useTabsStore.getState().stripOrder.map((r: { kind: string; id: string }) => `${r.kind}:${r.id}`)
const activeRefs = () => {
  const s = useTabsStore.getState()
  const item = s.items.find((i: { id: string }) => i.id === s.activeItemId)
  return item?.kind === 'tab' ? `${item.ref.kind}:${item.ref.id}` : null
}

beforeEach(() => {
  useTabsStore.setState({
    ...emptyTabStripLayout(),
    stripOrder: [],
    groups: undefined,
    customizations: undefined,
  })
})

describe('tab store: open, activate, close', () => {
  it('opens heal and repository tabs and activates the newest', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(repo('r1'))
    s.ensurePresent(heal('h1'))
    assert.deepEqual(strip(), ['repository:r1', 'heal:h1'])
    assert.equal(activeRefs(), 'heal:h1')
  })

  it('opening an already-open tab does not duplicate it', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.ensurePresent(heal('h1'))
    assert.deepEqual(strip(), ['heal:h1'])
  })

  it('background open adds a tab without taking the selection', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.ensurePresentInBackground(heal('h2'))
    assert.deepEqual(strip(), ['heal:h1', 'heal:h2'])
    assert.equal(activeRefs(), 'heal:h1')
  })

  it('focusRef activates an open tab', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.ensurePresent(heal('h2'))
    s.focusRef(heal('h1'))
    assert.equal(activeRefs(), 'heal:h1')
  })

  it('closing the active tab drops it and moves the selection to a remaining tab', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.ensurePresent(repo('r1'))
    s.dropRef(repo('r1'))
    assert.deepEqual(strip(), ['heal:h1'])
    assert.equal(activeRefs(), 'heal:h1')
    s.dropRef(heal('h1'))
    assert.deepEqual(strip(), [])
    assert.equal(useTabsStore.getState().activeItemId, null)
  })
})

describe('tab store: reorder', () => {
  it('moveRef moves a tab to the target index', () => {
    const s = useTabsStore.getState()
    for (const t of [heal('a'), heal('b'), repo('c')]) s.ensurePresent(t)
    s.moveRef(repo('c'), 0)
    assert.deepEqual(strip(), ['repository:c', 'heal:a', 'heal:b'])
  })

  it('setStripOrder reorders to the given order', () => {
    const s = useTabsStore.getState()
    for (const t of [heal('a'), heal('b'), heal('c')]) s.ensurePresent(t)
    s.setStripOrder([heal('c'), heal('a'), heal('b')])
    assert.deepEqual(strip(), ['heal:c', 'heal:a', 'heal:b'])
  })

  it('reorderItem moves by item id', () => {
    const s = useTabsStore.getState()
    for (const t of [heal('a'), heal('b')]) s.ensurePresent(t)
    const first = useTabsStore.getState().items[0]
    assert.ok(first)
    s.reorderItem({ itemId: first.id, targetIndex: 2 })
    assert.deepEqual(strip(), ['heal:b', 'heal:a'])
  })
})

describe('tab store: repository groups are derived', () => {
  const group = { id: 'repo-1', name: 'acme/web', color: '#abcdef' }

  it('puts a heal tab in its repository group with the derived name and colour', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.setRepositoryGroup(heal('h1'), group)
    const state = useTabsStore.getState()
    assert.equal(state.groups?.['repo-1']?.name, 'acme/web')
    assert.equal(state.groups?.['repo-1']?.color, '#abcdef')
    assert.equal(state.groups?.['repo-1']?.organizationOwnerId, REPOSITORY_GROUP_OWNER)
    assert.equal(state.customizations?.['heal:h1']?.groupId, 'repo-1')
  })

  it('a later derivation renames and recolours the group, and keeps its fold', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.setRepositoryGroup(heal('h1'), group)
    s.setGroupCollapsed('repo-1', true)
    s.setRepositoryGroup(heal('h1'), { ...group, name: 'acme/renamed', color: '#111111' })
    const g = useTabsStore.getState().groups?.['repo-1']
    assert.equal(g?.name, 'acme/renamed')
    assert.equal(g?.color, '#111111')
    assert.equal(g?.collapsed, true)
  })

  it('the only client-written customization is the pending group', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('h1'))
    s.setTabCustomization(heal('h1'), { pendingGroupId: 'repo-1' })
    const c = useTabsStore.getState().customizations?.['heal:h1']
    assert.equal(c?.pendingGroupId, 'repo-1')
    assert.equal(useTabsStore.getState().groups?.['repo-1'], undefined)
  })

  it('ignores a group for a tab that is not open', () => {
    useTabsStore.getState().setRepositoryGroup(heal('ghost'), group)
    assert.equal(useTabsStore.getState().groups?.['repo-1'], undefined)
  })
})

describe('tab store: split pairs are data only', () => {
  it('stores a pair of tabs as one split item', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('a'))
    s.ensurePresent(repo('b'))
    s.pair({ left: heal('a'), right: repo('b'), splitId: 'sp1', leftRatio: 0.4 })
    const items = useTabsStore.getState().items
    assert.equal(items.length, 1)
    const split = items[0]
    assert.equal(split?.kind, 'split')
    assert.equal(split?.kind === 'split' && split.leftRatio, 0.4)
    assert.deepEqual(strip(), ['heal:a', 'repository:b'])
  })

  it('survives a persist round trip', () => {
    const s = useTabsStore.getState()
    s.ensurePresent(heal('a'))
    s.ensurePresent(heal('b'))
    s.pair({ left: heal('a'), right: heal('b'), splitId: 'sp1', leftRatio: 0.5 })
    const { items, activeItemId, systemTabs, customizations, groups } = useTabsStore.getState()
    const revived = migrateTabsPersistedState(
      JSON.parse(
        JSON.stringify({ version: 2, items, activeItemId, systemTabs, customizations, groups }),
      ),
    )
    assert.equal(revived.items[0]?.kind, 'split')
    assert.deepEqual(
      flattenLayoutRefs(revived).map((r: { id: string }) => r.id),
      ['a', 'b'],
    )
  })
})

describe('tab store: persistence', () => {
  it('writes through the seeded writer, never straight to disk', async () => {
    useTabsStore.getState().ensurePresent(heal('persisted'))
    await new Promise((r) => setTimeout(r, 400))
    assert.ok(writes.includes('adamant:tabs'))
  })
})
