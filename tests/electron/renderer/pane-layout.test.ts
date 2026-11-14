import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  closeOtherPanes,
  closePane,
  closePanesToRight,
  cyclePane,
  defaultPaneLayout,
  focusOtherPaneGroup,
  insertBesideKind,
  movePane,
  movePaneToOtherGroup,
  openPane,
  paneDropIndex,
  sanitizePaneLayout,
  selectPane,
  splitPane,
  startsKindRun,
  type PaneLayout,
  type PanePolicy,
} from '../../../apps/desktop/src/renderer/stores/workspace-view/pane-layout.ts'
import {
  browserPaneId,
  filePaneId,
  isSavedWorkspacePaneId,
  isWorkspacePaneId,
  pathBaseName,
  terminalPaneId,
  workspaceKeyOf,
  workspacePaneKind,
  workspacePaneTarget,
  workspacePathFromKey,
  type WorkspacePaneId,
} from '../../../apps/desktop/src/renderer/stores/workspace-view/workspace-panes.ts'

// A workspace's panes: `agent` is the anchor, and the letter before the digit is the kind.
const POLICY: PanePolicy = { anchor: 'agent', kindOf: (pane) => pane.replace(/\d+$/, '') }
const START = defaultPaneLayout('agent')

/** A layout as "tabs with the active one starred | second group", which is what the strip draws. */
const shape = (layout: PaneLayout): string => {
  const group = (g: { tabs: ReadonlyArray<string>; active: string }): string =>
    g.tabs.map((tab) => (tab === g.active ? `*${tab}` : tab)).join(' ')
  return layout.secondary === null
    ? group(layout.primary)
    : `${group(layout.primary)} | ${group(layout.secondary)} (${layout.focused}, ${layout.direction})`
}

const open = (layout: PaneLayout, ...panes: string[]): PaneLayout =>
  panes.reduce((current, pane) => openPane(current, pane, POLICY), layout)

describe('pane tabs: kinds sit together', () => {
  it('a new tab opens beside the last tab of its kind, not at the end', () => {
    const layout = open(START, 'term1', 'file1', 'term2', 'file2', 'diff')
    assert.equal(shape(layout), 'agent term1 term2 file1 file2 *diff')
    assert.equal(shape(open(layout, 'term3')), 'agent term1 term2 *term3 file1 file2 diff')
  })

  it('the first tab of a kind goes to the end', () => {
    assert.deepEqual(insertBesideKind(['agent', 'term1'], 'file1', POLICY.kindOf), [
      'agent',
      'term1',
      'file1',
    ])
  })

  it('opening a pane that is already open only shows it', () => {
    const layout = open(START, 'term1', 'file1')
    assert.equal(shape(open(layout, 'term1')), 'agent *term1 file1')
  })

  it('knows where one kind ends and the next begins, for the gap the strip draws', () => {
    const tabs = ['agent', 'term1', 'term2', 'file1']
    assert.deepEqual(
      tabs.map((_, index) => startsKindRun(tabs, index, POLICY.kindOf)),
      [false, true, false, true],
    )
  })
})

describe('pane tabs: closing', () => {
  const layout = open(START, 'term1', 'term2', 'file1', 'file2')

  it('never closes the anchor', () => {
    assert.equal(closePane(layout, 'agent', POLICY), layout)
  })

  it('close others keeps the tab and the anchor', () => {
    assert.equal(shape(closeOtherPanes(layout, 'primary', 'term2', POLICY)), 'agent *term2')
  })

  it('close to the right keeps everything up to the tab, and shows it if the showing tab went', () => {
    assert.equal(shape(closePanesToRight(layout, 'primary', 'term2', POLICY)), 'agent term1 *term2')
    const showingFirst = selectPane(layout, 'primary', 'term1')
    assert.equal(
      shape(closePanesToRight(showingFirst, 'primary', 'term2', POLICY)),
      'agent *term1 term2',
    )
  })

  it('changes nothing when there is nothing to close', () => {
    assert.equal(closePanesToRight(layout, 'primary', 'file2', POLICY), layout)
    const alone = open(START, 'term1')
    assert.equal(closeOtherPanes(alone, 'primary', 'term1', POLICY), alone)
  })
})

describe('pane tabs: two groups', () => {
  const layout = open(START, 'term1', 'file1', 'file2')

  it('splits a tab off to the right or down, and focuses it', () => {
    assert.equal(
      shape(splitPane(layout, 'file1', 'row', POLICY)),
      'agent term1 *file2 | *file1 (secondary, row)',
    )
    assert.equal(
      shape(splitPane(layout, 'term1', 'column', POLICY)),
      'agent file1 *file2 | *term1 (secondary, column)',
    )
  })

  it('never makes a third group: a second split joins the group, beside its kind', () => {
    const once = splitPane(layout, 'file1', 'row', POLICY)
    const twice = splitPane(splitPane(once, 'term1', 'row', POLICY), 'file2', 'row', POLICY)
    assert.equal(shape(twice), '*agent | file1 *file2 term1 (secondary, row)')
  })

  it('a tab already in the second group only turns the split', () => {
    const split = splitPane(layout, 'file1', 'row', POLICY)
    assert.equal(
      shape(splitPane(split, 'file1', 'column', POLICY)),
      'agent term1 *file2 | *file1 (secondary, column)',
    )
  })

  it('the anchor is never split off or moved', () => {
    assert.equal(splitPane(layout, 'agent', 'row', POLICY), layout)
    assert.equal(movePaneToOtherGroup(layout, 'agent', POLICY), layout)
    assert.equal(movePane(layout, 'agent', 'primary', 3, POLICY), layout)
  })

  it('moves a tab to the other group and back; the second group closes when it empties', () => {
    const moved = movePaneToOtherGroup(layout, 'term1', POLICY)
    assert.equal(shape(moved), 'agent file1 *file2 | *term1 (secondary, row)')
    // Back in the first group it is the only terminal, so it goes to the end.
    const back = movePaneToOtherGroup(moved, 'term1', POLICY)
    assert.equal(shape(back), 'agent file1 file2 *term1')
    assert.equal(back.focused, 'primary')
  })

  it('focus moves between the groups, and next and previous stay inside the focused one', () => {
    const split = splitPane(layout, 'file1', 'row', POLICY)
    const first = focusOtherPaneGroup(split)
    assert.equal(first.focused, 'primary')
    assert.equal(shape(cyclePane(first, 1)), '*agent term1 file2 | *file1 (primary, row)')
    assert.equal(shape(cyclePane(first, -1)), 'agent *term1 file2 | *file1 (primary, row)')
    // One group, one tab: nothing to move to.
    assert.equal(focusOtherPaneGroup(START), START)
    assert.equal(cyclePane(START, 1), START)
  })
})

describe('pane tabs: dragging', () => {
  const layout = open(START, 'term1', 'term2', 'term3', 'file1', 'file2')
  const tabs = layout.primary.tabs

  it('reorders a tab among others of its kind', () => {
    assert.equal(
      shape(movePane(layout, 'term3', 'primary', 1, POLICY)),
      'agent *term3 term1 term2 file1 file2',
    )
    assert.equal(
      shape(movePane(layout, 'term1', 'primary', 4, POLICY)),
      'agent term2 term3 *term1 file1 file2',
    )
  })

  it('keeps a tab with its kind when it is dropped among another', () => {
    // Dropped at the far end, past the files: it stops at the end of the terminals.
    assert.equal(
      shape(movePane(layout, 'term1', 'primary', 6, POLICY)),
      'agent term2 term3 *term1 file1 file2',
    )
    // Dropped among the terminals: a file stops at the start of the files.
    assert.equal(
      shape(movePane(layout, 'file2', 'primary', 2, POLICY)),
      'agent term1 term2 term3 *file2 file1',
    )
  })

  it('nothing lands in front of the anchor', () => {
    assert.equal(paneDropIndex(tabs, 'term3', 0, POLICY), 1)
    assert.equal(paneDropIndex(tabs, 'diff', 0, POLICY), 1)
  })

  it('a tab that is alone of its kind goes to the nearest gap between two kinds', () => {
    // Without `diff` the rest reads: agent | term1 term2 term3 | file1 file2.
    assert.equal(paneDropIndex(tabs, 'diff', 2, POLICY), 1)
    assert.equal(paneDropIndex(tabs, 'diff', 3, POLICY), 4)
    assert.equal(paneDropIndex(tabs, 'diff', 4, POLICY), 4)
    // Halfway between two gaps, it takes the earlier one.
    assert.equal(paneDropIndex(tabs, 'diff', 5, POLICY), 4)
    assert.equal(paneDropIndex(tabs, 'diff', 99, POLICY), 6)
  })

  it('dropping a tab where it already is leaves the order alone and shows it', () => {
    assert.equal(
      shape(movePane(layout, 'term2', 'primary', 2, POLICY)),
      'agent term1 *term2 term3 file1 file2',
    )
  })

  it('drags a tab across to the other group, beside its kind there', () => {
    const split = splitPane(layout, 'file1', 'row', POLICY)
    const across = movePane(split, 'file2', 'secondary', 0, POLICY)
    assert.equal(shape(across), 'agent term1 term2 *term3 | *file2 file1 (secondary, row)')
    const terminalAcross = movePane(across, 'term1', 'secondary', 1, POLICY)
    // Between two files is not a gap; the nearest one is the start.
    assert.equal(shape(terminalAcross), 'agent term2 *term3 | *term1 file2 file1 (secondary, row)')
  })

  it('dragging the last tab out of the second group closes it', () => {
    const split = splitPane(layout, 'file1', 'row', POLICY)
    const home = movePane(split, 'file1', 'primary', 99, POLICY)
    assert.equal(home.secondary, null)
    assert.equal(shape(home), 'agent term1 term2 term3 file2 *file1')
  })
})

describe('pane tabs: a layout read back from disk', () => {
  const isPane = (value: unknown): value is string =>
    typeof value === 'string' && /^(agent|term\d|file\d|diff)$/.test(value)

  it('puts the anchor first, gathers kinds, drops unknown and repeated panes', () => {
    const repaired = sanitizePaneLayout(
      {
        primary: { tabs: ['file1', 'term1', 'bogus', 'file2', 'term1'], active: 'file2' },
        secondary: { tabs: ['file1', 'diff', 'agent'], active: 'nope' },
        focused: 'secondary',
        splitRatio: 9,
        direction: 'column',
      },
      POLICY,
      isPane,
    )
    assert.equal(shape(repaired), 'agent file1 *file2 term1 | *diff (secondary, column)')
    assert.equal(repaired.splitRatio, 0.75)
  })

  it('gives the default for anything that is not a layout', () => {
    assert.equal(shape(sanitizePaneLayout(null, POLICY, isPane)), '*agent')
    assert.equal(shape(sanitizePaneLayout({ primary: 7, secondary: [] }, POLICY, isPane)), '*agent')
    assert.equal(sanitizePaneLayout({}, POLICY, isPane).direction, 'row')
  })
})

describe('workspace panes: ids', () => {
  it('names a pane by what it shows', () => {
    assert.equal(workspacePaneKind('agent'), 'agent')
    assert.equal(workspacePaneKind('changes'), 'changes')
    assert.equal(workspacePaneKind(terminalPaneId('t-1')), 'terminal')
    assert.equal(workspacePaneKind(browserPaneId('b-1')), 'browser')
    assert.equal(workspacePaneKind(filePaneId('src/a:b.ts')), 'file')
    assert.equal(workspacePaneTarget(filePaneId('src/a:b.ts')), 'src/a:b.ts')
    assert.equal(workspacePaneTarget(terminalPaneId('t-1')), 't-1')
    assert.equal(workspacePaneTarget('agent'), '')
  })

  it('accepts only pane ids of a known shape', () => {
    const valid: WorkspacePaneId[] = ['agent', 'changes', 'file:README.md', 'terminal:t-1']
    for (const pane of valid) assert.equal(isWorkspacePaneId(pane), true, pane)
    for (const value of ['file:', 'terminal:', 'sandbox', '', 7, null, 'file:'.padEnd(5000, 'x')]) {
      assert.equal(isWorkspacePaneId(value), false, String(value))
    }
  })

  it('does not save a terminal or a browser tab, which end with the app', () => {
    assert.equal(isSavedWorkspacePaneId('file:README.md'), true)
    assert.equal(isSavedWorkspacePaneId('changes'), true)
    assert.equal(isSavedWorkspacePaneId('terminal:t-1'), false)
    assert.equal(isSavedWorkspacePaneId('browser:b-1'), false)
  })

  it('reads the last name of a path, whichever way it is written', () => {
    assert.equal(pathBaseName('/Users/a/code/app'), 'app')
    assert.equal(pathBaseName('/Users/a/code/app/'), 'app')
    assert.equal(pathBaseName('C:\\code\\app'), 'app')
    assert.equal(pathBaseName('src/main.ts'), 'main.ts')
    assert.equal(pathBaseName('/'), '/')
  })
})

describe('workspace panes: the key a folder has in a route', () => {
  it('round-trips a path through one URL-safe segment', () => {
    for (const path of [
      '/Users/a/code/app',
      '/Users/a/my projects/caf\u00e9 & co',
      'C:\\Users\\a\\code\\app',
      '/tmp/a?b#c%2F..',
    ]) {
      const key = workspaceKeyOf(path)
      assert.match(key, /^[A-Za-z0-9_-]+$/)
      assert.equal(workspacePathFromKey(key), path)
    }
  })

  it('refuses a key that is not one it wrote', () => {
    assert.equal(workspacePathFromKey(''), null)
    assert.equal(workspacePathFromKey('../../etc'), null)
    assert.equal(workspacePathFromKey('%2FUsers%2Fa'), null)
    // Decodes to a relative path, which is not a folder main could list.
    assert.equal(workspacePathFromKey(workspaceKeyOf('code/app')), null)
    // The same path with padding is a second spelling.
    assert.equal(workspacePathFromKey(`${workspaceKeyOf('/a')}=`), null)
    // Bytes that are not text.
    assert.equal(workspacePathFromKey('L_-A'), null)
    assert.equal(workspacePathFromKey(workspaceKeyOf('/a\0b')), null)
  })
})
