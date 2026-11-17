import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  isReservedBranchName,
  isValidBranchName,
  managedWorktreeDir as mainManagedWorktreeDir,
  worktreeRemovalRefusal,
} from '../../../apps/desktop/src/main/git-worktrees.mts'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// Seeded before the store module loads, as main.tsx does; the writer is a spy, so nothing hits disk.
seedLocalSettings({}, { setLocalSetting: async () => {} })
const { worktreeBranchNameError, proposeWorktreeBranch } = await import(
  `${SRC}/lib/worktree/worktree-branch-name.ts`
)
const { managedWorktreeDir } = await import(`${SRC}/lib/worktree/managed-worktree-dir.ts`)
const tiers = await import(`${SRC}/lib/worktree/worktree-tier.ts`)
const { deriveWorkspaceChipLabel } = await import(`${SRC}/lib/worktree/workspace-chip-label.ts`)
const { useWorkspaceSelectionStore } = await import(
  `${SRC}/stores/workspaces/workspace-selection-store.ts`
)

const ROOT = '/Users/a/.adamant/worktrees'

const worktree = (overrides: Record<string, unknown> = {}) => ({
  path: `${ROOT}/acme__app/fix-a`,
  branch: 'fix/a',
  sourceBranch: null,
  head: '1234abc1234abc1234abc1234abc1234abc1234a',
  isMain: false,
  managed: true,
  locked: false,
  prunable: false,
  dirtyCount: 0 as number | null,
  ...overrides,
})

const NAMES = [
  'main',
  'adamant-local/brave-otter',
  'fix/a.b_c-1',
  'a'.repeat(200),
  '',
  'a'.repeat(201),
  '-b',
  '--upload-pack=x',
  '/abs',
  'a/',
  'a.',
  'a.lock',
  'a.lock/b',
  'a..b',
  'a//b',
  '.hidden',
  'a/.b',
  'a@{1}',
  'has space',
  'tab\there',
  'semi;colon',
  'back\\slash',
  'tilde~1',
  '$(id)',
  'ünicode',
  'adamant/run-1',
  'Adamant/x',
  'adamant',
  'adamantine',
]

describe('the form and main agree on a branch name', () => {
  it('gives a reason exactly when main would refuse the name', () => {
    for (const name of NAMES) {
      const mainAccepts = isValidBranchName(name) && !isReservedBranchName(name)
      assert.equal(worktreeBranchNameError(name) === null, mainAccepts, JSON.stringify(name))
    }
  })

  it('says what is wrong in one sentence', () => {
    assert.equal(worktreeBranchNameError(''), 'Enter a branch name.')
    assert.match(worktreeBranchNameError('has space'), /spaces/)
    assert.match(worktreeBranchNameError('-b'), /start with "-"/)
    assert.match(worktreeBranchNameError('a..b'), /"\.\."/)
    assert.match(worktreeBranchNameError('adamant/run-1'), /reserved/)
  })

  it('proposes a name under the prefix that main accepts', () => {
    for (let round = 0; round < 50; round += 1) {
      const name = proposeWorktreeBranch('adamant-local/')
      assert.ok(name.startsWith('adamant-local/'), name)
      assert.equal(worktreeBranchNameError(name), null, name)
      assert.equal(isValidBranchName(name), true, name)
    }
  })
})

describe('the form and main agree on the folder', () => {
  it('previews the directory main will create', () => {
    const cases: Array<[string, { name: string; remote: string | null }, string]> = [
      [ROOT, { name: 'app', remote: 'acme/app' }, 'adamant-local/brave-otter'],
      [`${ROOT}/`, { name: 'my app!', remote: null }, 'fix/a'],
      [ROOT, { name: '.dotfiles', remote: null }, 'x'],
      [ROOT, { name: 'app', remote: 'acme/app/extra' }, 'a/b/c'],
      [ROOT, { name: '..', remote: '../..' }, 'v1.2.3'],
      ['C:\\Users\\a\\.adamant\\worktrees', { name: 'app', remote: 'acme/app' }, 'fix/a'],
    ]
    for (const [root, workspace, branch] of cases) {
      assert.equal(
        managedWorktreeDir(root, workspace, branch),
        mainManagedWorktreeDir(root, workspace, branch),
      )
    }
  })
})

describe('worktree tiers', () => {
  it('leads with the fact that decides whether a worktree can go', () => {
    const tierOf = (overrides: Record<string, unknown>) =>
      tiers.worktreeTier(worktree(overrides)).tier
    assert.equal(tierOf({ isMain: true, managed: false }), 'checkout')
    assert.equal(tierOf({ prunable: true, dirtyCount: null }), 'missing')
    assert.equal(tierOf({ managed: false }), 'external')
    assert.equal(tierOf({ locked: true }), 'locked')
    assert.equal(tierOf({ dirtyCount: null }), 'unknown')
    assert.equal(tierOf({}), 'clean')
    assert.equal(tierOf({ dirtyCount: 4 }), 'changes')
  })

  it('labels the change count, singular and plural', () => {
    assert.equal(tiers.worktreeTier(worktree({ dirtyCount: 1 })).label, '1 change')
    assert.equal(tiers.worktreeTier(worktree({ dirtyCount: 12 })).label, '12 changes')
  })

  it('keeps the change count beside a pill that says something else', () => {
    assert.equal(tiers.worktreeChangesFact(worktree({ isMain: true, dirtyCount: 2 })), '2 changes')
    assert.equal(tiers.worktreeChangesFact(worktree({ managed: false, dirtyCount: 1 })), '1 change')
    assert.equal(tiers.worktreeChangesFact(worktree({ dirtyCount: 2 })), null)
    assert.equal(tiers.worktreeChangesFact(worktree({ isMain: true })), null)
  })

  it('explains a refused removal in the words main uses', () => {
    const variants = [
      {},
      { dirtyCount: 1 },
      { dirtyCount: 7 },
      { dirtyCount: null },
      { prunable: true, dirtyCount: null },
      { locked: true },
      { locked: true, dirtyCount: 3 },
      { managed: false },
      { isMain: true, managed: false },
    ]
    for (const overrides of variants) {
      const candidate = worktree(overrides)
      assert.equal(
        tiers.worktreeRemoveBlockedReason(candidate),
        worktreeRemovalRefusal(candidate),
        JSON.stringify(overrides),
      )
    }
  })

  it('names a detached HEAD by its short SHA', () => {
    assert.equal(tiers.worktreeBranchLabel(worktree()), 'fix/a')
    assert.equal(tiers.worktreeBranchLabel(worktree({ branch: null })), 'detached at 1234abc')
  })

  it('searches branch and path without case', () => {
    const rows = [
      worktree(),
      worktree({ path: `${ROOT}/acme__app/Feature-Login`, branch: 'feature/login' }),
      worktree({ path: '/Users/a/code/app', branch: null }),
    ]
    assert.equal(tiers.filterWorktrees(rows, '').length, 3)
    assert.equal(tiers.filterWorktrees(rows, '  LOGIN ').length, 1)
    assert.equal(tiers.filterWorktrees(rows, 'code/app').length, 1)
    assert.equal(tiers.filterWorktrees(rows, 'nothing').length, 0)
  })
})

describe('the chip label', () => {
  const workspace = { path: '/Users/a/code/app', name: 'app', remote: 'acme/app', branch: 'main' }
  const label = (input: Record<string, unknown>) =>
    deriveWorkspaceChipLabel({
      workspace,
      mode: 'local',
      draftBranch: '',
      worktreePath: null,
      worktrees: null,
      ...input,
    })

  it('reads folder and branch for the checkout', () => {
    assert.deepEqual(label({}), {
      icon: 'local',
      folder: 'app',
      target: 'main',
      source: null,
      missing: false,
    })
  })

  it('names the new branch and where it starts from', () => {
    const next = label({ mode: 'new-worktree', draftBranch: 'adamant-local/brave-otter' })
    assert.deepEqual(
      [next.icon, next.target, next.source],
      ['worktree', 'adamant-local/brave-otter', 'main'],
    )
    assert.equal(label({ mode: 'new-worktree' }).target, 'New worktree')
  })

  it('reads the chosen worktree, and flags one that is gone', () => {
    const chosen = worktree()
    const input = { mode: 'existing-worktree', worktreePath: chosen.path }
    assert.equal(label({ ...input, worktrees: [chosen] }).target, 'fix/a')
    assert.equal(label({ ...input, worktrees: [chosen] }).missing, false)
    assert.equal(label({ ...input, worktrees: [] }).missing, true)
    assert.equal(label({ ...input, worktrees: [worktree({ prunable: true })] }).missing, true)
    // Before the listing arrives the folder name is shown, and nothing is called missing yet.
    assert.deepEqual([label(input).target, label(input).missing], ['fix-a', false])
  })
  it('shows where an existing worktree was made from, when git said so', () => {
    const input = { mode: 'existing-worktree', worktreePath: worktree().path }
    const made = worktree({ sourceBranch: 'origin/main' })
    assert.equal(label({ ...input, worktrees: [made] }).source, 'origin/main')
    assert.equal(label({ ...input, worktrees: [worktree()] }).source, null)
    // Before the listing arrives nothing is known, so nothing is claimed.
    assert.equal(label(input).source, null)
  })
})

describe('the workspace selection store', () => {
  const state = () => useWorkspaceSelectionStore.getState()
  beforeEach(() => {
    useWorkspaceSelectionStore.setState({
      workspacePath: null,
      mode: 'local',
      worktreePath: null,
      draftBranch: '',
    })
  })

  it('choosing a worktree switches to the existing-worktree mode', () => {
    state().selectWorkspace('/a/app')
    state().selectWorktree(`${ROOT}/acme__app/fix-a`)
    assert.deepEqual(
      [state().mode, state().worktreePath],
      ['existing-worktree', `${ROOT}/acme__app/fix-a`],
    )
  })

  it('switching folder drops the other folder’s worktree but keeps a typed branch name', () => {
    state().selectWorkspace('/a/app')
    state().selectWorktree(`${ROOT}/acme__app/fix-a`)
    state().setDraftBranch('adamant-local/brave-otter')
    state().selectWorkspace('/a/lib')
    assert.deepEqual(
      [state().workspacePath, state().mode, state().worktreePath, state().draftBranch],
      ['/a/lib', 'local', null, 'adamant-local/brave-otter'],
    )
  })

  it('re-selecting the same folder changes nothing', () => {
    state().selectWorkspace('/a/app')
    state().selectWorktree(`${ROOT}/acme__app/fix-a`)
    state().selectWorkspace('/a/app')
    assert.equal(state().mode, 'existing-worktree')
  })

  it('rejects a damaged saved value field by field', () => {
    const merge = useWorkspaceSelectionStore.persist.getOptions().merge
    assert.ok(merge)
    const merged = merge(
      { workspacePath: 7, mode: 'sideways', worktreePath: '', draftBranch: 'x'.repeat(500) },
      state(),
    )
    assert.deepEqual(
      [merged.workspacePath, merged.mode, merged.worktreePath, merged.draftBranch.length],
      [null, 'local', null, 200],
    )
    const kept = merge(
      { workspacePath: '/a/app', mode: 'new-worktree', worktreePath: null, draftBranch: 'fix/a' },
      state(),
    )
    assert.deepEqual(
      [kept.workspacePath, kept.mode, kept.draftBranch],
      ['/a/app', 'new-worktree', 'fix/a'],
    )
  })
})
