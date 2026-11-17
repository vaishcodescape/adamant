import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DirectoryListing, SweepEntry, Worktree } from '@adamant/desktop-contract'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'
import type { FileTreeRow } from '../../../apps/desktop/src/renderer/lib/workspace/file-tree-rows.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does; the writer never touches disk.
seedLocalSettings({}, { setLocalSetting: async () => {} })
const store = await import(`${SRC}/stores/workspace-view/workspace-view-store.ts`)
const panes = await import(`${SRC}/stores/workspace-view/workspace-panes.ts`)
const navigator = await import(`${SRC}/stores/workspace-view/workspace-navigator.ts`)
const kind = await import(`${SRC}/stores/tabs/kinds/workspace.ts`)
const tree = await import(`${SRC}/lib/workspace/file-tree-rows.ts`)
const sweep = await import(`${SRC}/lib/worktree/sweep-selection.ts`)
const summary = await import(`${SRC}/components/workspace-shell/sharing-summary.ts`)

const RAIL = ['agent', 'terminals', 'browsers', 'changes', 'files', 'sharing']

describe('workspace shell: the rail', () => {
  it('hides and shows panels, keeping the rail order', () => {
    const hidden = store.withPanelHidden(RAIL, [], 'files', true)
    assert.deepEqual(hidden, ['files'])
    assert.deepEqual(store.visiblePanels(RAIL, hidden), [
      'agent',
      'terminals',
      'browsers',
      'changes',
      'sharing',
    ])
    assert.deepEqual(store.withPanelHidden(RAIL, hidden, 'files', false), [])
  })

  it('never hides the last panel, and a saved list that hides all of them hides none', () => {
    let hidden: string[] = []
    for (const panel of RAIL) hidden = store.withPanelHidden(RAIL, hidden, panel, true)
    assert.equal(store.visiblePanels(RAIL, hidden).length, 1)
    assert.deepEqual(store.visiblePanels(['a', 'b'], ['a', 'b']), ['a', 'b'])
  })

  it('drops names the rail does not have', () => {
    assert.deepEqual(store.withPanelHidden(RAIL, ['simulators', 'files'], 'sharing', true), [
      'files',
      'sharing',
    ])
  })

  it('keeps the sidebar width in its range', () => {
    assert.equal(store.clampSidebarWidth(10), store.SIDEBAR_MIN_WIDTH)
    assert.equal(store.clampSidebarWidth(9000), store.SIDEBAR_MAX_WIDTH)
    assert.equal(store.clampSidebarWidth(Number.NaN), store.SIDEBAR_DEFAULT_WIDTH)
    assert.equal(store.clampSidebarWidth(300.4), 300)
  })

  it('keeps Changes and Files lit together, and a click on either collapses them', () => {
    const hidden: string[] = []
    assert.equal(navigator.sidebarShowsNavigator('changes', hidden), true)
    assert.equal(navigator.railSelectsPanel('changes', 'files', hidden), true)
    assert.equal(navigator.panelAfterRailClick('changes', 'files', hidden), null)
    assert.equal(navigator.panelAfterRailClick('files', 'agent', hidden), 'agent')
    // Hiding Files leaves Changes on its own, so the two no longer collapse each other.
    assert.equal(navigator.sidebarShowsNavigator('changes', ['files']), false)
    assert.equal(navigator.panelAfterRailClick('changes', 'files', ['files']), 'files')
  })

  it('folds a section, and opening it from a shortcut unfolds it', () => {
    const view = store.useWorkspaceViewStore
    view.getState().toggleNavigatorSection('files')
    assert.deepEqual(view.getState().navigatorCollapsed, ['files'])
    view.getState().toggleNavigatorSection('files')
    assert.deepEqual(view.getState().navigatorCollapsed, [])
    view.getState().toggleNavigatorSection('changes')
    view.getState().showPanel('changes')
    assert.deepEqual(view.getState().navigatorCollapsed, [])
    assert.equal(view.getState().panel, 'changes')
  })

  it('keeps the divider inside its range, and a path breaks into crumbs', () => {
    assert.equal(navigator.clampNavigatorRatio(0), navigator.NAVIGATOR_MIN_RATIO)
    assert.equal(navigator.clampNavigatorRatio(2), navigator.NAVIGATOR_MAX_RATIO)
    assert.equal(navigator.clampNavigatorRatio(Number.NaN), navigator.NAVIGATOR_DEFAULT_RATIO)
    assert.deepEqual(panes.pathCrumbs('src/components/a.ts'), {
      directories: [
        { name: 'src', path: 'src' },
        { name: 'components', path: 'src/components' },
      ],
      name: 'a.ts',
    })
    assert.equal(panes.parentDirectory('README.md'), null)
    assert.deepEqual(panes.directoryChain('src/components'), ['src', 'src/components'])
  })

  it('opens a file’s parent directories and leaves ones already open', () => {
    const view = store.useWorkspaceViewStore
    const key = panes.workspaceKeyOf('/Users/a/code/app')
    view.getState().expandDirectories(key, ['src'])
    view.getState().expandDirectories(key, panes.directoryChain('src/components/workspace'))
    assert.deepEqual(view.getState().expandedDirectories[key], [
      'src',
      'src/components',
      'src/components/workspace',
    ])
  })

  it('shares one width between surfaces and toggles the sidebar back to its last panel', () => {
    const view = store.useWorkspaceViewStore
    view.getState().setSidebarWidth(320)
    assert.equal(view.getState().sidebarWidth, 320)
    view.getState().showPanel('files')
    view.getState().toggleSidebar()
    assert.equal(view.getState().panel, null)
    view.getState().toggleSidebar()
    assert.equal(view.getState().panel, 'files')
  })
})

describe('workspace view: what is saved', () => {
  it('a saved layout loses the terminal and browser tabs, which end with the app', () => {
    const layout = store.sanitizeWorkspaceLayout({
      primary: {
        tabs: ['terminal:t1', 'file:src/a.ts', 'changes', 'browser:b1'],
        active: 'terminal:t1',
      },
      secondary: { tabs: ['terminal:t2'], active: 'terminal:t2' },
    })
    assert.deepEqual(layout.primary.tabs, ['agent', 'file:src/a.ts', 'changes'])
    // The showing terminal is gone, so the first tab that survived shows instead.
    assert.equal(layout.primary.active, 'file:src/a.ts')
    assert.equal(layout.secondary, null)
  })

  it('opens a terminal beside the other terminals and closes it when asked', () => {
    const view = store.useWorkspaceViewStore
    const key = panes.workspaceKeyOf('/Users/a/code/app')
    view.getState().openPane(key, 'terminal:t1', null)
    view.getState().openPane(key, 'file:README.md', null)
    view.getState().openPane(key, 'terminal:t2', null)
    const layout = store.workspaceLayoutOf(view.getState().layouts, key)
    assert.deepEqual(layout.primary.tabs, ['agent', 'terminal:t1', 'terminal:t2', 'file:README.md'])
    view.getState().closePane(key, 'terminal:t1')
    assert.deepEqual(store.workspaceLayoutOf(view.getState().layouts, key).primary.tabs, [
      'agent',
      'terminal:t2',
      'file:README.md',
    ])
  })
})

describe('workspace tabs: the route', () => {
  it('round-trips a folder through its pathname', () => {
    const key = panes.workspaceKeyOf('/Users/a/my code/app')
    const pathname = kind.workspacePathname(key)
    assert.equal(kind.workspaceKeyFromPath(pathname), key)
    assert.equal(kind.workspaceHeaderTab(key).name, 'app')
  })

  it('has one key for no folder, which names no path', () => {
    assert.equal(panes.workspacePathFromKey(panes.EMPTY_WORKSPACE_KEY), null)
    assert.equal(kind.workspaceKeyFromPath('/workspaces/none'), 'none')
    assert.equal(kind.workspaceHeaderTab('none').name, 'Workspace')
  })

  it('refuses a pathname whose key is not one this app writes', () => {
    assert.equal(kind.workspaceKeyFromPath('/workspaces/..%2F..%2Fetc'), null)
    assert.equal(kind.workspaceKeyFromPath('/workspaces/%E0%A4%A'), null)
    assert.equal(kind.workspaceKeyFromPath('/heals/abc'), null)
  })
})

const listing = (
  paths: Array<[string, 'file' | 'directory']>,
  truncated = false,
): DirectoryListing => ({
  entries: paths.map(([path, entryKind]) => ({
    name: path.split('/').at(-1) ?? path,
    path,
    kind: entryKind,
  })),
  truncated,
})

describe('files: the lazy tree', () => {
  const listings = new Map<string, DirectoryListing>([
    [
      '',
      listing([
        ['src', 'directory'],
        ['docs', 'directory'],
        ['README.md', 'file'],
      ]),
    ],
    [
      'src',
      listing(
        [
          ['src/app', 'directory'],
          ['src/main.ts', 'file'],
        ],
        true,
      ),
    ],
  ])
  const read = (directory: string) => {
    const found = listings.get(directory)
    if (found !== undefined) return { state: 'ready', listing: found } as const
    return directory === 'docs' ? ({ state: 'error' } as const) : ({ state: 'loading' } as const)
  }
  const shape = (rows: FileTreeRow[]) =>
    rows.map((row) =>
      row.kind === 'entry'
        ? `${'  '.repeat(row.depth)}${row.expanded ? 'v ' : ''}${row.entry.name}`
        : `${'  '.repeat(row.depth)}(${row.kind} ${row.directory})`,
    )

  it('lists the top, and each open folder under itself', () => {
    assert.deepEqual(shape(tree.fileTreeRows(read, new Set())), ['src', 'docs', 'README.md'])
    assert.deepEqual(shape(tree.fileTreeRows(read, new Set(['src', 'src/app', 'docs']))), [
      'v src',
      '  v app',
      '    (loading src/app)',
      '  main.ts',
      '  (truncated src)',
      'v docs',
      '  (error docs)',
      'README.md',
    ])
  })
})

const worktree = (path: string): Worktree => ({
  path,
  branch: path.split('/').at(-1) ?? null,
  sourceBranch: null,
  head: '1234abc1234abc1234abc1234abc1234abc1234a',
  isMain: false,
  managed: true,
  locked: false,
  prunable: false,
  dirtyCount: 0,
})
const entry = (path: string, removable: boolean): SweepEntry => ({
  worktree: worktree(path),
  workspacePath: '/code/app',
  workspaceName: 'app',
  defaultBranch: 'main',
  removable,
  reason: removable ? 'No changes, and it is already in main.' : 'Has 1 uncommitted change.',
})

describe('sweep: what the dialog offers', () => {
  const entries = [entry('/w/a', true), entry('/w/b', false), entry('/w/c', true)]

  it('ticks every removable worktree and lists the rest as kept', () => {
    assert.deepEqual([...sweep.initialSweepSelection(entries)], ['/w/a', '/w/c'])
    const groups = sweep.groupSweep(entries)
    assert.deepEqual(
      groups.kept.map((kept: SweepEntry) => kept.worktree.path),
      ['/w/b'],
    )
  })

  it('removes only ticked rows that are still removable in the latest reading', () => {
    const reread = [entry('/w/a', false), entry('/w/b', false), entry('/w/c', true)]
    assert.deepEqual(sweep.sweepTargets(reread, new Set(['/w/a', '/w/b', '/w/c'])), ['/w/c'])
  })

  it('says what one press will do, and what happened', () => {
    assert.equal(sweep.sweepActionLabel(0), 'Remove worktrees')
    assert.equal(sweep.sweepActionLabel(1), 'Remove 1 worktree')
    assert.equal(sweep.sweepActionLabel(3), 'Remove 3 worktrees')
    assert.equal(
      sweep.sweepOutcomeMessage({ removed: ['a', 'b'], failed: [] }),
      'Removed 2 worktrees.',
    )
    assert.equal(
      sweep.sweepOutcomeMessage({ removed: ['a'], failed: [{}] }),
      'Removed 1 worktree. Could not remove 1 worktree.',
    )
    assert.equal(
      sweep.sweepOutcomeMessage({ removed: [], failed: [{}, {}] }),
      'Could not remove 2 worktrees.',
    )
  })
})

describe('sharing: the summary', () => {
  it('summarises a heal with its pull request, sandbox and patch', () => {
    const text = summary.healSummaryMarkdown({
      title: 'app · 1234abc',
      status: 'Needs review',
      repository: 'acme/app',
      sourceSha: '1234abc',
      branch: 'adamant/run-1',
      pullRequest: { number: 12, url: 'https://github.com/acme/app/pull/12' },
      files: [
        { path: 'src/a.ts', additions: 3, deletions: 1 },
        { path: 'logo.png', additions: null, deletions: null },
      ],
      sandbox: [
        { attempt: 1, verdict: 'Failed' },
        { attempt: 2, verdict: 'Passed' },
      ],
    })
    assert.match(text, /^## Heal: app · 1234abc\n/)
    assert.match(text, /- Pull request: \[#12\]\(https:\/\/github\.com\/acme\/app\/pull\/12\)/)
    assert.match(text, /- Sandbox: Passed on attempt 2 \(2 attempts\)/)
    assert.match(text, /### Patch: 2 files, \+3 −1/)
    assert.match(text, /- `src\/a\.ts` \(\+3 −1\)\n- `logo\.png`\n$/)
  })

  it('summarises a folder’s changes by group, and says when there are none', () => {
    const text = summary.workspaceSummaryMarkdown({
      name: 'app',
      branch: 'main',
      remote: null,
      staged: [{ path: 'a.ts', status: 'M', additions: 1, deletions: 0 }],
      changed: [],
      untracked: [{ path: 'odd`name.md', status: '?', additions: 4, deletions: 0 }],
      truncated: false,
    })
    assert.match(text, /### Staged: 1 file, \+1 −0\n\n- M `a\.ts`/)
    assert.doesNotMatch(text, /### Changed/)
    // A backtick in a path does not end the code span early.
    assert.match(text, /- \? `` odd`name\.md `` \(\+4 −0\)/)
    const clean = summary.workspaceSummaryMarkdown({
      name: 'app',
      branch: null,
      remote: 'acme/app',
      staged: [],
      changed: [],
      untracked: [],
      truncated: false,
    })
    assert.match(
      clean,
      /- Branch: detached HEAD\n- Repository: acme\/app\n\nNo uncommitted changes\.\n$/,
    )
  })
})
