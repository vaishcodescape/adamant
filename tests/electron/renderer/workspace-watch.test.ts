import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  movedPath,
  pathsUnder,
  staleReads,
} from '../../../apps/desktop/src/renderer/lib/workspace/watch-invalidation.ts'
import {
  defaultPaneLayout,
  retargetPanes,
} from '../../../apps/desktop/src/renderer/stores/workspace-view/pane-layout.ts'

const change = (paths: string[], extra: { git?: boolean; overflow?: boolean } = {}) => ({
  folder: '/repo',
  paths,
  git: extra.git ?? false,
  overflow: extra.overflow ?? false,
})

describe('staleReads', () => {
  it('re-reads the changed files, their own and every ancestor listing, and the status', () => {
    assert.deepEqual(staleReads(change(['src/ui/button.tsx'])), {
      everything: false,
      files: ['src/ui/button.tsx'],
      directories: ['', 'src', 'src/ui', 'src/ui/button.tsx'],
      status: true,
      folder: false,
    })
  })

  it('re-reads the status and the branch for a git change alone', () => {
    const stale = staleReads(change([], { git: true }))
    assert.deepEqual(stale.files, [])
    assert.deepEqual(stale.directories, [])
    assert.equal(stale.status, true)
    assert.equal(stale.folder, true)
  })

  it('re-reads everything after an overflow', () => {
    assert.equal(staleReads(change(['a'], { overflow: true })).everything, true)
  })
})

describe('pathsUnder and movedPath', () => {
  it('finds a path and everything under it, not its prefix siblings', () => {
    assert.deepEqual(pathsUnder(['src', 'src/a.ts', 'src-old/a.ts', 'lib/a.ts'], 'src'), [
      'src',
      'src/a.ts',
    ])
  })

  it('moves a path and a child of it', () => {
    assert.equal(movedPath('src/a.ts', 'src/a.ts', 'lib/b.ts'), 'lib/b.ts')
    assert.equal(movedPath('src/ui/a.ts', 'src', 'app'), 'app/ui/a.ts')
  })
})

describe('retargetPanes', () => {
  it('renames tabs in place and keeps the active one', () => {
    const layout = {
      ...defaultPaneLayout('agent'),
      primary: { tabs: ['agent', 'file:a.ts', 'file:b.ts'], active: 'file:a.ts' },
    }
    const next = retargetPanes(layout, (pane) => (pane === 'file:a.ts' ? 'file:src/a.ts' : pane))
    assert.deepEqual(next.primary, {
      tabs: ['agent', 'file:src/a.ts', 'file:b.ts'],
      active: 'file:src/a.ts',
    })
  })

  it('returns the same layout when nothing is renamed', () => {
    const layout = defaultPaneLayout('agent')
    assert.equal(
      retargetPanes(layout, (pane) => pane),
      layout,
    )
  })
})
