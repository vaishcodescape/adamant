import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DirectoryEntry } from '@adamant/desktop-contract'
import { withUnlistedDirectories } from '../../apps/desktop/src/main/workspace-file-rules.mts'
import {
  ChangeBatch,
  classifyChange,
  differsOnlyInCase,
  moveProblem,
} from '../../apps/desktop/src/main/workspace-watch-rules.mts'

describe('classifyChange', () => {
  it('reports a path inside the folder with forward slashes', () => {
    assert.deepEqual(classifyChange('src/app.ts', false), { kind: 'path', path: 'src/app.ts' })
    assert.deepEqual(classifyChange('src\\app.ts', true), { kind: 'path', path: 'src/app.ts' })
    assert.deepEqual(classifyChange('./README.md', false), { kind: 'path', path: 'README.md' })
  })

  it('turns the repository state into a git change and ignores the rest of .git', () => {
    assert.deepEqual(classifyChange('.git/index', false), { kind: 'git' })
    assert.deepEqual(classifyChange('.git/HEAD', false), { kind: 'git' })
    assert.deepEqual(classifyChange('.git/refs/heads/main', false), { kind: 'git' })
    assert.deepEqual(classifyChange('.git/objects/ab/cdef', false), { kind: 'ignore' })
    assert.deepEqual(classifyChange('.git/index.lock', false), { kind: 'ignore' })
  })

  it('ignores dependency folders, Finder files and a save’s temporary file', () => {
    assert.deepEqual(classifyChange('node_modules/react/index.js', false), { kind: 'ignore' })
    assert.deepEqual(classifyChange('web/node_modules/x', false), { kind: 'ignore' })
    assert.deepEqual(classifyChange('src/.DS_Store', false), { kind: 'ignore' })
    assert.deepEqual(
      classifyChange('src/.app.ts.adamant-0b4c2c1e-6a5b-4a3e-9d1f-1c2b3a4d5e6f.tmp', false),
      { kind: 'ignore' },
    )
  })

  it('says it does not know when the platform gives no name', () => {
    assert.deepEqual(classifyChange(null, false), { kind: 'unknown' })
    assert.deepEqual(classifyChange('', false), { kind: 'unknown' })
  })
})

describe('ChangeBatch', () => {
  it('gathers distinct paths in order and starts fresh after a take', () => {
    const batch = new ChangeBatch(10)
    assert.equal(batch.empty, true)
    batch.add({ kind: 'path', path: 'b.ts' })
    batch.add({ kind: 'path', path: 'a.ts' })
    batch.add({ kind: 'path', path: 'b.ts' })
    assert.equal(batch.add({ kind: 'ignore' }), false)
    assert.deepEqual(batch.take(), { paths: ['a.ts', 'b.ts'], git: false, overflow: false })
    assert.equal(batch.empty, true)
  })

  it('carries a git change on its own', () => {
    const batch = new ChangeBatch(10)
    batch.add({ kind: 'git' })
    assert.deepEqual(batch.take(), { paths: [], git: true, overflow: false })
  })

  it('stops listing past its limit and asks for a full read', () => {
    const batch = new ChangeBatch(2)
    for (const path of ['a', 'b', 'c', 'd']) batch.add({ kind: 'path', path })
    assert.deepEqual(batch.take(), { paths: [], git: false, overflow: true })
  })

  it('treats an unnamed change as an overflow', () => {
    const batch = new ChangeBatch(10)
    batch.add({ kind: 'path', path: 'a' })
    batch.add({ kind: 'unknown' })
    assert.equal(batch.take().overflow, true)
  })
})

describe('moveProblem', () => {
  it('refuses a move to the same path and a folder into itself', () => {
    assert.equal(moveProblem('src', 'src'), 'That is already its name.')
    assert.equal(moveProblem('src', 'src/inner/src'), 'A folder cannot be moved into itself.')
  })

  it('allows a rename, a move, and a sibling that only shares a prefix', () => {
    assert.equal(moveProblem('src/a.ts', 'src/b.ts'), null)
    assert.equal(moveProblem('src/a.ts', 'lib/a.ts'), null)
    assert.equal(moveProblem('src', 'src-old'), null)
  })
})

describe('differsOnlyInCase', () => {
  it('finds a case-only rename', () => {
    assert.equal(differsOnlyInCase('Readme.md', 'README.md'), true)
    assert.equal(differsOnlyInCase('a.ts', 'a.ts'), false)
    assert.equal(differsOnlyInCase('a.ts', 'b.ts'), false)
  })
})

describe('withUnlistedDirectories', () => {
  const entries: DirectoryEntry[] = [
    { name: 'lib', path: 'src/lib', kind: 'directory' },
    { name: 'app.ts', path: 'src/app.ts', kind: 'file' },
  ]

  it('adds an empty directory among the others, before the files', () => {
    assert.deepEqual(withUnlistedDirectories(entries, ['api', 'zeta'], 'src'), [
      { name: 'api', path: 'src/api', kind: 'directory' },
      { name: 'lib', path: 'src/lib', kind: 'directory' },
      { name: 'zeta', path: 'src/zeta', kind: 'directory' },
      { name: 'app.ts', path: 'src/app.ts', kind: 'file' },
    ])
  })

  it('never adds .git or a directory already listed, and names top-level ones bare', () => {
    assert.deepEqual(withUnlistedDirectories(entries, ['lib', '.git'], 'src'), entries)
    assert.deepEqual(withUnlistedDirectories([], ['docs'], ''), [
      { name: 'docs', path: 'docs', kind: 'directory' },
    ])
  })
})
