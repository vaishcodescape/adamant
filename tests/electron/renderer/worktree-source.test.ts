import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  availableSource,
  filterWorktreeSourceOptions,
  parseWorktreeSource,
  worktreeBranchFor,
  worktreeRequest,
  worktreeSourceOptions,
} from '../../../apps/desktop/src/renderer/lib/worktree/worktree-source.ts'

describe('worktree sources', () => {
  const branches = ['main', 'feature/login', 'fix/typo']

  it('offers carrying uncommitted work only when there is some', () => {
    const dirty = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: 3,
      branches,
      remoteBranches: [],
      checkedOut: new Set(['main']),
    })
    assert.deepEqual(
      dirty.map((option) => [option.id, option.label, option.group]),
      [
        ['carry:', 'main with your 3 changes', 'new'],
        ['current:', 'main', 'new'],
        ['branch:feature/login', 'feature/login', 'new'],
        ['branch:fix/typo', 'fix/typo', 'new'],
        ['existing:feature/login', 'Check out feature/login', 'existing'],
        ['existing:fix/typo', 'Check out fix/typo', 'existing'],
      ],
    )
    const clean = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: 0,
      branches,
      remoteBranches: [],
      checkedOut: new Set(['main']),
    })
    assert.ok(!clean.some((option) => option.id === 'carry:'))
  })

  it('does not offer a branch that is already checked out in a worktree', () => {
    const options = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: null,
      branches,
      remoteBranches: [],
      checkedOut: new Set(['main', 'fix/typo']),
    })
    assert.ok(!options.some((option) => option.id === 'existing:fix/typo'))
    // It can still be forked from.
    assert.ok(options.some((option) => option.id === 'branch:fix/typo'))
  })

  it('offers remote branches to fork from, after the local ones', () => {
    const options = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: 0,
      branches,
      // `fix/typo` is also a local branch, so it is not offered a second time.
      remoteBranches: ['origin/main', 'origin/feature/login', 'origin/release', 'fix/typo'],
      checkedOut: new Set(['main']),
    })
    assert.deepEqual(
      options.map((option) => [option.id, option.label, option.group]),
      [
        ['current:', 'main', 'new'],
        ['branch:feature/login', 'feature/login', 'new'],
        ['branch:fix/typo', 'fix/typo', 'new'],
        ['branch:origin/main', 'origin/main (remote)', 'new'],
        ['branch:origin/feature/login', 'origin/feature/login (remote)', 'new'],
        ['branch:origin/release', 'origin/release (remote)', 'new'],
        ['existing:feature/login', 'Check out feature/login', 'existing'],
        ['existing:fix/typo', 'Check out fix/typo', 'existing'],
      ],
    )
  })

  it('turns each source into the request main expects', () => {
    assert.deepEqual(worktreeRequest('/r', ' new-a ', { kind: 'current' }), {
      workspacePath: '/r',
      branch: 'new-a',
      baseRef: null,
      checkout: 'new',
    })
    assert.deepEqual(worktreeRequest('/r', 'new-b', { kind: 'carry' }), {
      workspacePath: '/r',
      branch: 'new-b',
      baseRef: null,
      checkout: 'new',
      carryChanges: true,
    })
    assert.deepEqual(worktreeRequest('/r', 'new-c', { kind: 'branch', name: 'fix/typo' }), {
      workspacePath: '/r',
      branch: 'new-c',
      baseRef: 'fix/typo',
      checkout: 'new',
    })
    // An existing branch ignores the typed name: it is checked out under its own.
    assert.deepEqual(worktreeRequest('/r', 'typed', { kind: 'existing', name: 'feature/login' }), {
      workspacePath: '/r',
      branch: 'feature/login',
      baseRef: null,
      checkout: 'existing',
    })
    assert.equal(worktreeBranchFor({ kind: 'existing', name: 'x' }, 'typed'), 'x')
  })

  it('starts a new local branch from a remote branch', () => {
    assert.deepEqual(worktreeRequest('/r', 'new-d', { kind: 'branch', name: 'origin/release' }), {
      workspacePath: '/r',
      branch: 'new-d',
      baseRef: 'origin/release',
      checkout: 'new',
    })
  })

  it('falls back to the current branch when a saved choice no longer fits', () => {
    const options = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: 0,
      branches,
      remoteBranches: ['origin/release'],
      checkedOut: new Set(['main']),
    })
    assert.deepEqual(availableSource({ kind: 'carry' }, options), { kind: 'current' })
    assert.deepEqual(availableSource({ kind: 'branch', name: 'gone' }, options), {
      kind: 'current',
    })
    assert.deepEqual(availableSource({ kind: 'branch', name: 'fix/typo' }, options), {
      kind: 'branch',
      name: 'fix/typo',
    })
    // A saved remote choice stays while that remote branch is still listed.
    assert.deepEqual(availableSource({ kind: 'branch', name: 'origin/release' }, options), {
      kind: 'branch',
      name: 'origin/release',
    })
  })

  it('reads a saved choice back defensively', () => {
    assert.deepEqual(parseWorktreeSource(null), { kind: 'current' })
    assert.deepEqual(parseWorktreeSource({ kind: 'branch' }), { kind: 'current' })
    assert.deepEqual(parseWorktreeSource({ kind: 'existing', name: 'a' }), {
      kind: 'existing',
      name: 'a',
    })
    assert.deepEqual(parseWorktreeSource({ kind: 'carry' }), { kind: 'carry' })
  })

  it('filters the sources by what is typed, keeping their order', () => {
    const options = worktreeSourceOptions({
      currentBranch: 'main',
      dirtyCount: null,
      branches: ['main', 'feature/login', 'fix/typo'],
      remoteBranches: ['origin/main', 'origin/feature/login', 'origin/release'],
      checkedOut: new Set(['main']),
    })
    const ids = (query: string): string[] =>
      filterWorktreeSourceOptions(options, query).map((option) => option.id)

    assert.equal(filterWorktreeSourceOptions(options, ''), options)
    assert.equal(filterWorktreeSourceOptions(options, '   '), options)
    assert.deepEqual(ids('LOGIN'), [
      'branch:feature/login',
      'branch:origin/feature/login',
      'existing:feature/login',
    ])
    assert.deepEqual(ids('origin rel'), ['branch:origin/release'])
    assert.deepEqual(ids('no-such-branch'), [])
  })
})
