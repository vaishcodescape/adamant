import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings, localSettingsStorage } = await import(
  `${SRC}/lib/persist/local-settings-storage.ts`
)
// Seeded before the store module loads, as main.tsx does; the writer never touches disk.
seedLocalSettings({}, { setLocalSetting: async () => {} })
const view = await import(`${SRC}/stores/heals/heal-view-store.ts`)
const {
  useHealViewStore,
  DEFAULT_HEAL_LAYOUT,
  HEAL_VIEW_MAX_RUNS,
  canSplitHealPane,
  closeHealPane,
  healLayoutOf,
  openHealPane,
  sanitizeHealLayout,
  setHealSplitRatio,
  splitHealPaneRight,
} = view

interface Layout {
  primary: { tabs: string[]; active: string }
  secondary: { tabs: string[]; active: string } | null
  focused: string
  splitRatio: number
}

const store = () => useHealViewStore.getState()
const layout = (runId: string): Layout => healLayoutOf(store().layouts, runId)
/** A layout as "tabs with the active one starred | second group", which is what the strip draws. */
const shape = (l: Layout) => {
  const group = (g: { tabs: string[]; active: string }) =>
    g.tabs.map((tab) => (tab === g.active ? `*${tab}` : tab)).join(' ')
  return l.secondary === null
    ? group(l.primary)
    : `${group(l.primary)} | ${group(l.secondary)} (${l.focused})`
}

beforeEach(() => {
  useHealViewStore.setState({ panel: 'timeline', layouts: {}, recent: [], reveal: null })
})

describe('heal view: canvas tabs', () => {
  it('a heal opens on its transcript, which cannot be closed', () => {
    assert.equal(shape(layout('r1')), '*transcript')
    store().closePane('r1', 'transcript')
    assert.equal(shape(layout('r1')), '*transcript')
  })

  it('opening a pane adds its tab and shows it; opening it again only selects it', () => {
    store().openPane('r1', 'changes', null)
    store().openPane('r1', 'sandbox', null)
    assert.equal(shape(layout('r1')), 'transcript changes *sandbox')
    store().openPane('r1', 'changes', null)
    assert.equal(shape(layout('r1')), 'transcript *changes sandbox')
  })

  it('closing the tab that is showing hands over to the tab on its left', () => {
    store().openPane('r1', 'changes', null)
    store().openPane('r1', 'sandbox', null)
    store().closePane('r1', 'sandbox')
    assert.equal(shape(layout('r1')), 'transcript *changes')
    store().closePane('r1', 'changes')
    assert.equal(shape(layout('r1')), '*transcript')
  })

  it('closing a background tab leaves the showing tab alone', () => {
    store().openPane('r1', 'changes', null)
    store().openPane('r1', 'sandbox', null)
    store().closePane('r1', 'changes')
    assert.equal(shape(layout('r1')), 'transcript *sandbox')
  })

  it('keeps each heal its own arrangement', () => {
    store().openPane('r1', 'changes', null)
    assert.equal(shape(layout('r2')), '*transcript')
  })
})

describe('heal view: splitting in two', () => {
  it('moves the showing tab into a second group and focuses it', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    assert.equal(shape(layout('r1')), '*transcript | *changes (secondary)')
    assert.equal(layout('r1').splitRatio, 0.5)
  })

  it('cannot split while the transcript is the showing tab', () => {
    assert.equal(canSplitHealPane(DEFAULT_HEAL_LAYOUT), false)
    store().splitRight('r1')
    assert.equal(shape(layout('r1')), '*transcript')
  })

  it('never makes a third group: a second split joins the one on the right', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().focusGroup('r1', 'primary')
    store().openPane('r1', 'sandbox', null)
    store().splitRight('r1')
    assert.equal(shape(layout('r1')), '*transcript | changes *sandbox (secondary)')
  })

  it('closing the second group’s last tab removes the group and refocuses the first', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().closePane('r1', 'changes')
    assert.equal(shape(layout('r1')), '*transcript')
    assert.equal(layout('r1').focused, 'primary')
  })

  it('opens a new pane in the focused group, and finds one that is open in the other', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().openPane('r1', 'sandbox', null)
    assert.equal(shape(layout('r1')), '*transcript | changes *sandbox (secondary)')
    store().openPane('r1', 'transcript', null)
    assert.equal(shape(layout('r1')), '*transcript | changes *sandbox (primary)')
    store().openPane('r1', 'changes', null)
    assert.equal(shape(layout('r1')), '*transcript | *changes sandbox (secondary)')
  })

  it('the group that was clicked last is the focused one', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().selectPane('r1', 'primary', 'transcript')
    assert.equal(layout('r1').focused, 'primary')
    store().focusGroup('r1', 'secondary')
    assert.equal(layout('r1').focused, 'secondary')
  })

  it('closing the group closes every tab in it', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().openPane('r1', 'sandbox', null)
    store().closeSecondaryGroup('r1')
    assert.equal(shape(layout('r1')), '*transcript')
  })

  it('keeps the divider between a quarter and three quarters', () => {
    store().openPane('r1', 'changes', null)
    store().splitRight('r1')
    store().setSplitRatio('r1', 0.9)
    assert.equal(layout('r1').splitRatio, 0.75)
    store().setSplitRatio('r1', 0.1)
    assert.equal(layout('r1').splitRatio, 0.25)
    store().setSplitRatio('r1', 0.6)
    assert.equal(layout('r1').splitRatio, 0.6)
    assert.equal(setHealSplitRatio(DEFAULT_HEAL_LAYOUT, Number.NaN).splitRatio, 0.5)
  })

  it('changes nothing, and wakes no subscriber, when an action has no effect', () => {
    store().openPane('r1', 'changes', null)
    let calls = 0
    const stop = useHealViewStore.subscribe(() => (calls += 1))
    store().selectPane('r1', 'primary', 'changes')
    store().closePane('r1', 'pull-request')
    store().focusGroup('r1', 'secondary')
    stop()
    assert.equal(calls, 0)
  })
})

describe('heal view: the rail', () => {
  it('opens a panel, switches to another, and collapses on the open one', () => {
    assert.equal(store().panel, 'timeline')
    store().togglePanel('changes')
    assert.equal(store().panel, 'changes')
    store().togglePanel('changes')
    assert.equal(store().panel, null)
    store().togglePanel('sandbox')
    assert.equal(store().panel, 'sandbox')
  })
})

describe('heal view: scroll requests', () => {
  it('opening a pane at a target asks that pane to reveal it, once', () => {
    store().openPane('r1', 'changes', 'server/auth/token.py')
    const reveal = store().reveal
    assert.deepEqual(
      [reveal.runId, reveal.pane, reveal.target],
      ['r1', 'changes', 'server/auth/token.py'],
    )
    // A stale answer must not eat a newer request.
    store().openPane('r1', 'transcript', '2-0')
    store().clearReveal(reveal.nonce)
    assert.equal(store().reveal.target, '2-0')
    store().clearReveal(store().reveal.nonce)
    assert.equal(store().reveal, null)
  })

  it('opening a pane without a target leaves a pending request alone', () => {
    store().openPane('r1', 'changes', 'a.py')
    store().openPane('r1', 'sandbox', null)
    assert.equal(store().reveal.target, 'a.py')
  })
})

describe('heal view: what is remembered', () => {
  it(`remembers ${HEAL_VIEW_MAX_RUNS} heals and forgets the one arranged longest ago`, () => {
    for (let n = 0; n < HEAL_VIEW_MAX_RUNS; n += 1) store().openPane(`run-${n}`, 'changes', null)
    // Touching the oldest makes it the newest, so the next one out is run-1.
    store().openPane('run-0', 'sandbox', null)
    store().openPane('one-more', 'changes', null)
    assert.equal(Object.keys(store().layouts).length, HEAL_VIEW_MAX_RUNS)
    assert.equal(store().recent.length, HEAL_VIEW_MAX_RUNS)
    assert.equal(shape(layout('run-0')), 'transcript changes *sandbox')
    assert.equal(shape(layout('run-1')), '*transcript')
    assert.equal(shape(layout('run-2')), 'transcript *changes')
  })

  it('saves the panel and the layouts, and not the scroll request', () => {
    store().togglePanel('sandbox')
    store().openPane('r1', 'changes', 'a.py')
    const saved = JSON.parse(localSettingsStorage.getItem('adamant:heal-view')).state
    assert.deepEqual(Object.keys(saved).sort(), ['layouts', 'panel', 'recent'])
    assert.equal(saved.panel, 'sandbox')
    assert.deepEqual(saved.recent, ['r1'])
  })

  it('a run id that names an object member still gets the default layout', () => {
    assert.equal(healLayoutOf({}, 'constructor'), DEFAULT_HEAL_LAYOUT)
    store().openPane('__proto__', 'changes', null)
    assert.equal(shape(layout('__proto__')), 'transcript *changes')
    assert.equal(shape(layout('toString')), '*transcript')
  })

  it('repairs a layout read back from another build', () => {
    const repaired = sanitizeHealLayout({
      primary: { tabs: ['changes', 'terminal', 'changes'], active: 'terminal' },
      secondary: { tabs: ['changes', 'transcript', 'sandbox'], active: 'browser' },
      focused: 'secondary',
      splitRatio: 4,
    })
    // The transcript goes back to the first group, a pane is open once, unknown panes are gone.
    assert.equal(shape(repaired), 'transcript *changes | *sandbox (secondary)')
    assert.equal(repaired.splitRatio, 0.75)
    assert.equal(shape(sanitizeHealLayout(null)), '*transcript')
    assert.equal(
      shape(sanitizeHealLayout({ primary: { tabs: ['transcript'] }, secondary: { tabs: [] } })),
      '*transcript',
    )
  })

  it('the layout functions return a new layout and leave the one they were given', () => {
    const opened = openHealPane(DEFAULT_HEAL_LAYOUT, 'changes')
    const split = splitHealPaneRight(opened)
    const closed = closeHealPane(split, 'changes')
    assert.equal(shape(DEFAULT_HEAL_LAYOUT), '*transcript')
    assert.equal(shape(opened), 'transcript *changes')
    assert.equal(shape(split), '*transcript | *changes (secondary)')
    assert.equal(shape(closed), '*transcript')
  })
})
