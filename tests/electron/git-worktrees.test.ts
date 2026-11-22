import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { parseStatusPorcelain } from '../../apps/desktop/src/main/workspace-file-rules.mts'
import {
  countStatusLines,
  describeGitFailure,
  gitEnvironment,
  isAbsolutePath,
  isPathInside,
  isReservedBranchName,
  isValidBaseRef,
  isValidBranchName,
  managedWorktreeDir,
  parseWorkspaceRegistry,
  parseWorktreePorcelain,
  parseBranchSource,
  remoteSlug,
  toWorktree,
  worktreeAddArgs,
  worktreeRemovalRefusal,
} from '../../apps/desktop/src/main/git-worktrees.mts'

const SHA = '1234abc1234abc1234abc1234abc1234abc1234a'

it('reports a real worktree merge conflict and preserves the local edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adamant-worktree-conflict-'))
  const checkout = join(root, 'feature checkout')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.name', 'Adamant test')
    git(root, 'config', 'user.email', 'adamant@example.invalid')
    await writeFile(join(root, 'conflict.txt'), 'base\n')
    git(root, 'add', 'conflict.txt')
    git(root, 'commit', '-m', 'base')
    git(
      root,
      ...worktreeAddArgs({ target: checkout, branch: 'feature', existing: false, baseRef: 'main' }),
    )
    await writeFile(join(root, 'conflict.txt'), 'main\n')
    git(root, 'commit', '-am', 'main edit')
    await writeFile(join(checkout, 'conflict.txt'), 'feature\n')
    git(checkout, 'commit', '-am', 'feature edit')
    await writeFile(join(checkout, 'local.txt'), 'local edit\n')
    assert.throws(() => git(checkout, 'merge', '--no-edit', 'main'), { status: 1 })
    const conflict = await readFile(join(checkout, 'conflict.txt'), 'utf8')
    const status = parseStatusPorcelain(git(checkout, 'status', '--porcelain=v1', '-z'))
    assert.deepEqual(
      status.changed.map(({ path, status }) => [path, status]),
      [['conflict.txt', 'U']],
    )
    assert.deepEqual(
      status.untracked.map(({ path }) => path),
      ['local.txt'],
    )
    assert.match(conflict, /<<<<<<< HEAD/)
    assert.equal(await readFile(join(checkout, 'local.txt'), 'utf8'), 'local edit\n')
    assert.match(await readFile(join(root, 'conflict.txt'), 'utf8'), /^main\r?\n$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
const ROOT = '/Users/a/.adamant/worktrees'

const PORCELAIN = [
  'worktree /Users/a/code/app',
  `HEAD ${SHA}`,
  'branch refs/heads/main',
  '',
  `worktree ${ROOT}/acme__app/adamant-local-brave-otter`,
  `HEAD ${SHA}`,
  'branch refs/heads/adamant-local/brave-otter',
  '',
  'worktree /Users/a/code/app-detached',
  `HEAD ${SHA}`,
  'detached',
  '',
  'worktree /Users/a/code/app-locked',
  `HEAD ${SHA}`,
  'branch refs/heads/locked',
  'locked',
  '',
  'worktree /Users/a/code/app-locked-why',
  `HEAD ${SHA}`,
  'branch refs/heads/locked-why',
  'locked on a removable drive',
  '',
  `worktree ${ROOT}/acme__app/gone`,
  `HEAD ${SHA}`,
  'detached',
  'prunable gitdir file points to non-existent location',
  '',
].join('\n')

describe('git worktree add', () => {
  it('starts a new branch without tracking the base, including a remote one', () => {
    assert.deepEqual(
      worktreeAddArgs({
        target: '/wt/new-d',
        branch: 'new-d',
        existing: false,
        baseRef: 'origin/release',
      }),
      ['worktree', 'add', '--no-track', '-b', 'new-d', '--', '/wt/new-d', 'origin/release'],
    )
    assert.deepEqual(
      worktreeAddArgs({ target: '/wt/new-a', branch: 'new-a', existing: false, baseRef: null }),
      ['worktree', 'add', '--no-track', '-b', 'new-a', '--', '/wt/new-a'],
    )
  })

  it('checks out an existing branch as it is', () => {
    assert.deepEqual(
      worktreeAddArgs({
        target: '/wt/feature',
        branch: 'feature/login',
        existing: true,
        baseRef: null,
      }),
      ['worktree', 'add', '--', '/wt/feature', 'feature/login'],
    )
  })
})

describe('git worktree list --porcelain', () => {
  const entries = parseWorktreePorcelain(PORCELAIN)

  it('reads every entry, the main checkout first', () => {
    assert.equal(entries.length, 6)
    assert.deepEqual(entries[0], {
      path: '/Users/a/code/app',
      head: SHA,
      branch: 'main',
      detached: false,
      bare: false,
      locked: false,
      lockedReason: null,
      prunable: false,
      prunableReason: null,
    })
  })

  it('keeps the slashes of a branch name and drops only refs/heads/', () => {
    assert.equal(entries[1]?.branch, 'adamant-local/brave-otter')
  })

  it('reports a detached HEAD as no branch', () => {
    assert.equal(entries[2]?.detached, true)
    assert.equal(entries[2]?.branch, null)
  })

  it('reads a lock with and without a reason', () => {
    assert.deepEqual([entries[3]?.locked, entries[3]?.lockedReason], [true, null])
    assert.deepEqual([entries[4]?.locked, entries[4]?.lockedReason], [true, 'on a removable drive'])
  })

  it('reads a prunable entry and its reason', () => {
    assert.equal(entries[5]?.prunable, true)
    assert.equal(entries[5]?.prunableReason, 'gitdir file points to non-existent location')
  })

  it('reads a bare repository, which has no HEAD line', () => {
    const [bare, linked] = parseWorktreePorcelain(
      `worktree /srv/app.git\nbare\n\nworktree /srv/app-wt\nHEAD ${SHA}\nbranch refs/heads/x\n`,
    )
    assert.deepEqual([bare?.bare, bare?.head, bare?.branch], [true, '', null])
    assert.equal(linked?.branch, 'x')
  })

  it('survives CRLF, a missing final blank line and empty output', () => {
    const crlf = parseWorktreePorcelain(
      `worktree C:/code/app\r\nHEAD ${SHA}\r\nbranch refs/heads/main`,
    )
    assert.deepEqual([crlf.length, crlf[0]?.path, crlf[0]?.branch], [1, 'C:/code/app', 'main'])
    assert.deepEqual(parseWorktreePorcelain(''), [])
  })

  it('drops an entry whose path is not absolute', () => {
    const parsed = parseWorktreePorcelain(`worktree ../elsewhere\nHEAD ${SHA}\n\nworktree /ok\n`)
    assert.deepEqual(
      parsed.map((entry) => entry.path),
      ['/ok'],
    )
  })

  it('counts changed and untracked files, ignoring blank lines', () => {
    assert.equal(countStatusLines(''), 0)
    assert.equal(countStatusLines(' M src/a.ts\n?? notes.txt\n'), 2)
  })
})

describe('branch names', () => {
  it('accepts ordinary names', () => {
    for (const name of ['main', 'adamant-local/brave-otter', 'fix/a.b_c-1', 'v1.2.3', 'a']) {
      assert.equal(isValidBranchName(name), true, name)
    }
  })

  it('rejects a name git could read as an option', () => {
    for (const name of ['-b', '--upload-pack=x', '--force', '-', '--']) {
      assert.equal(isValidBranchName(name), false, name)
      assert.equal(isValidBaseRef(name), false, name)
    }
  })

  it('rejects names that could leave their directory or are not refs', () => {
    const bad = [
      '',
      '/abs',
      'a/',
      'a.',
      'a.lock',
      'a.lock/b',
      'a..b',
      '../x',
      'a//b',
      '.hidden',
      'a/.b',
      'a@{1}',
      'has space',
      'semi;colon',
      'back\\slash',
      'tilde~1',
      'caret^',
      'colon:x',
      'star*',
      'new\nline',
      'nul\0',
      '$(id)',
      '`id`',
      'ünicode',
    ]
    for (const name of bad) assert.equal(isValidBranchName(name), false, JSON.stringify(name))
  })

  it('holds the length to 200 characters', () => {
    assert.equal(isValidBranchName('a'.repeat(200)), true)
    assert.equal(isValidBranchName('a'.repeat(201)), false)
  })

  it('accepts a branch or a commit SHA as a base, and nothing else', () => {
    for (const ref of ['main', 'origin/main', 'abc1234', SHA, 'a'.repeat(64)]) {
      assert.equal(isValidBaseRef(ref), true, ref)
    }
    for (const ref of ['', '-b', '--upload-pack=x', 'HEAD~1', 'main^', 'a b', 'main@{upstream}']) {
      assert.equal(isValidBaseRef(ref), false, ref)
    }
  })

  it('keeps adamant/ for the heal agent, whatever the case', () => {
    for (const name of ['adamant/run-1', 'Adamant/x', 'adamant']) {
      assert.equal(isReservedBranchName(name), true, name)
    }
    for (const name of ['adamant-local/x', 'feat/adamant/x', 'adamantine']) {
      assert.equal(isReservedBranchName(name), false, name)
    }
  })
})

describe('remote slugs', () => {
  it('reads owner/repo from https and ssh remotes', () => {
    const remotes = [
      'https://github.com/acme/app.git',
      'https://github.com/acme/app',
      'https://github.com/acme/app/',
      'http://git.example.com:3000/acme/app.git',
      'git@github.com:acme/app.git',
      'git@github.com:acme/app',
      'ssh://git@github.com/acme/app.git',
      'ssh://git@github.com:22/acme/app.git',
      '  https://github.com/acme/app.git\n',
    ]
    for (const url of remotes) assert.equal(remoteSlug(url), 'acme/app', url)
  })

  it('never returns a credential embedded in the URL', () => {
    assert.equal(remoteSlug('https://user:ghp_secret@github.com/acme/app.git'), 'acme/app')
  })

  it('returns null for anything that is not owner/repo', () => {
    const others = [
      '',
      '/srv/git/app.git',
      '../app',
      'file:///srv/git/acme/app.git',
      'C:/acme/app',
      'C:\\acme\\app',
      'https://github.com/acme',
      'https://gitlab.com/group/sub/app.git',
      'https://github.com/../app',
      'https://github.com/acme/..',
      'git@github.com:acme/app space',
    ]
    for (const url of others) assert.equal(remoteSlug(url), null, url)
  })
})

describe('the inside check', () => {
  it('accepts a path under the parent', () => {
    assert.equal(isPathInside('/a/b', '/a/b/c'), true)
    assert.equal(isPathInside('/a/b/', '/a/b/c/d'), true)
    assert.equal(isPathInside('/a/b', '/a/b/./c'), true)
  })

  it('is not fooled by a shared name prefix', () => {
    assert.equal(isPathInside('/a/b', '/a/bc'), false)
    assert.equal(isPathInside('/a/b', '/a/b-other/c'), false)
  })

  it('rejects the parent itself, its siblings and its ancestors', () => {
    assert.equal(isPathInside('/a/b', '/a/b'), false)
    assert.equal(isPathInside('/a/b', '/a/b/'), false)
    assert.equal(isPathInside('/a/b', '/a'), false)
    assert.equal(isPathInside('/a/b', '/a/c'), false)
    assert.equal(isPathInside('/a/b', '/'), false)
  })

  it('resolves .. before it compares', () => {
    assert.equal(isPathInside('/a/b', '/a/b/../c'), false)
    assert.equal(isPathInside('/a/b', '/a/b/c/../../../etc/passwd'), false)
    assert.equal(isPathInside('/a/b', '/a/b/c/../d'), true)
    assert.equal(isPathInside('/a/b', '/../../a/b/c'), true)
  })

  it('rejects relative paths, empty strings and NUL bytes', () => {
    assert.equal(isPathInside('/a/b', 'a/b/c'), false)
    assert.equal(isPathInside('/a/b', ''), false)
    assert.equal(isPathInside('', '/a/b'), false)
    assert.equal(isPathInside('a/b', 'a/b/c'), false)
    assert.equal(isPathInside('/a/b', '/a/b/c\0'), false)
  })

  it('refuses a backslash in a POSIX path instead of guessing what it means', () => {
    assert.equal(isPathInside('/a/b', '/a/b/c\\..\\..\\..\\etc'), false)
    assert.equal(isPathInside('/a/b', '/other\\..\\a/b/c'), false)
  })

  it('compares Windows paths by segment, either slash, without case', () => {
    const root = 'C:\\Users\\A\\.adamant\\worktrees'
    assert.equal(isPathInside(root, 'C:\\Users\\A\\.adamant\\worktrees\\acme__app\\x'), true)
    assert.equal(isPathInside(root, 'c:/users/a/.adamant/worktrees/acme__app/x'), true)
    assert.equal(isPathInside(root, 'C:\\Users\\A\\.adamant\\worktrees-old\\x'), false)
    assert.equal(isPathInside(root, 'D:\\Users\\A\\.adamant\\worktrees\\x'), false)
    assert.equal(isPathInside(root, 'C:\\Users\\A\\.adamant\\worktrees\\..\\..\\x'), false)
    assert.equal(isPathInside(root, '/Users/A/.adamant/worktrees/x'), false)
  })

  it('does not let .. climb out of a UNC share', () => {
    const root = '\\\\srv\\home\\a\\worktrees'
    assert.equal(isPathInside(root, '\\\\srv\\home\\a\\worktrees\\x'), true)
    assert.equal(isPathInside(root, '\\\\srv\\home\\..\\..\\srv\\home\\a\\worktrees\\x'), false)
    assert.equal(isPathInside(root, '\\\\srv\\other\\a\\worktrees\\x'), false)
  })

  it('knows an absolute path in either spelling', () => {
    for (const path of ['/a', '/', 'C:\\a', 'c:/a', '\\\\srv\\share\\a']) {
      assert.equal(isAbsolutePath(path), true, path)
    }
    for (const path of ['', 'a/b', './a', '../a', 'C:a', '\\\\srv', 'a\0']) {
      assert.equal(isAbsolutePath(path), false, JSON.stringify(path))
    }
  })
})

describe('the managed worktree directory', () => {
  it('is <root>/<owner>__<repo>/<branch with / as ->', () => {
    assert.equal(
      managedWorktreeDir(ROOT, { name: 'app', remote: 'acme/app' }, 'adamant-local/brave-otter'),
      `${ROOT}/acme__app/adamant-local-brave-otter`,
    )
  })

  it('uses the folder name when there is no remote', () => {
    assert.equal(
      managedWorktreeDir(`${ROOT}/`, { name: 'my app!', remote: null }, 'fix/a'),
      `${ROOT}/my-app-/fix-a`,
    )
  })

  it('joins with a backslash under a Windows root', () => {
    assert.equal(
      managedWorktreeDir(
        'C:\\Users\\a\\.adamant\\worktrees',
        { name: 'app', remote: 'acme/app' },
        'x',
      ),
      'C:\\Users\\a\\.adamant\\worktrees\\acme__app\\x',
    )
  })

  it('stays two levels under the root whatever it is handed', () => {
    const hostile: Array<[{ name: string; remote: string | null }, string]> = [
      [{ name: '..', remote: null }, '..'],
      [{ name: '../../etc', remote: null }, '../../../etc/passwd'],
      [{ name: 'app', remote: '../..' }, 'a/../../b'],
      [{ name: '', remote: 'acme/app/extra' }, ''],
      [{ name: '.', remote: './..' }, '.'],
      [{ name: 'a\\..\\b', remote: null }, 'x\\..\\..\\y'],
    ]
    for (const [workspace, branch] of hostile) {
      const dir = managedWorktreeDir(ROOT, workspace, branch)
      assert.equal(isPathInside(ROOT, dir), true, dir)
      const below = dir.slice(ROOT.length + 1).split('/')
      assert.equal(below.length, 2, dir)
      // A name may contain dots; it may not be one of the two that mean somewhere else.
      for (const name of below) assert.ok(name !== '' && name !== '.' && name !== '..', dir)
    }
  })
})

describe('the saved workspace list', () => {
  it('keeps absolute paths in order', () => {
    assert.deepEqual(parseWorkspaceRegistry('["/a/app","/b/lib"]', 50), ['/a/app', '/b/lib'])
  })

  it('drops duplicates, relative paths and anything that is not text', () => {
    const raw = JSON.stringify(['/a/app', '/a/app', 'relative/path', 7, null, { path: '/x' }, ''])
    assert.deepEqual(parseWorkspaceRegistry(raw, 50), ['/a/app'])
  })

  it('stops at the cap', () => {
    const raw = JSON.stringify(Array.from({ length: 60 }, (_, index) => `/repos/r${index}`))
    assert.equal(parseWorkspaceRegistry(raw, 50).length, 50)
  })

  it('reads a missing, damaged or wrongly shaped file as an empty list', () => {
    assert.deepEqual(parseWorkspaceRegistry(null, 50), [])
    assert.deepEqual(parseWorkspaceRegistry('{not json', 50), [])
    assert.deepEqual(parseWorkspaceRegistry('{"workspaces":["/a"]}', 50), [])
  })
})

describe('what may be removed', () => {
  const [main, managed, external, , , gone] = parseWorktreePorcelain(PORCELAIN)
  const roots = [ROOT]
  const worktree = (entry: typeof main, isMain: boolean, dirtyCount: number | null) => {
    assert.ok(entry)
    return toWorktree(entry, { isMain, roots, dirtyCount, sourceBranch: null })
  }

  it('marks only linked worktrees under the root as managed', () => {
    assert.equal(worktree(managed, false, 0).managed, true)
    assert.equal(worktree(external, false, 0).managed, false)
    assert.equal(worktree(main, true, 0).managed, false)
    // Even a main checkout that sits under the root is the user's own folder.
    assert.equal(worktree(managed, true, 0).managed, false)
  })

  it('allows a clean managed worktree and one whose folder is already gone', () => {
    assert.equal(worktreeRemovalRefusal(worktree(managed, false, 0)), null)
    assert.equal(worktreeRemovalRefusal(worktree(gone, false, null)), null)
  })

  it('refuses a worktree with changes, and says how many', () => {
    assert.equal(
      worktreeRemovalRefusal(worktree(managed, false, 3)),
      'Commit or discard its 3 changes first.',
    )
    assert.equal(
      worktreeRemovalRefusal(worktree(managed, false, 1)),
      'Commit or discard its 1 change first.',
    )
  })

  it('refuses when the changes could not be counted', () => {
    assert.match(worktreeRemovalRefusal(worktree(managed, false, null)) ?? '', /could not check/)
  })

  it('refuses the main checkout, an outside worktree and a locked one', () => {
    assert.match(worktreeRemovalRefusal(worktree(main, true, 0)) ?? '', /main checkout/)
    assert.match(worktreeRemovalRefusal(worktree(external, false, 0)) ?? '', /only removes/)
    const locked = { ...worktree(managed, false, 0), locked: true }
    assert.match(worktreeRemovalRefusal(locked) ?? '', /locked/)
  })
})

describe('git failures', () => {
  const none = { branch: null, baseRef: null }
  const failed = (stderr: string) => ({ kind: 'failed' as const, stderr })

  it('names a missing git and a timeout without reading stderr', () => {
    assert.match(describeGitFailure('inspect', { kind: 'missing', stderr: '' }, none), /installed/)
    assert.match(describeGitFailure('create', { kind: 'timeout', stderr: '' }, none), /too long/)
  })

  it('says a folder is not a repository', () => {
    assert.equal(
      describeGitFailure('inspect', failed('fatal: not a git repository (or any parent)'), none),
      'That folder is not a git repository.',
    )
  })

  it('says a branch exists or a base is missing, by name', () => {
    const names = { branch: 'fix/a', baseRef: 'nope' }
    assert.equal(
      describeGitFailure('create', failed("fatal: a branch named 'fix/a' already exists"), names),
      'A branch named fix/a already exists.',
    )
    assert.equal(
      describeGitFailure('create', failed('fatal: invalid reference: nope'), names),
      'The base nope was not found.',
    )
  })

  it('explains a refused removal', () => {
    const stderr = "fatal: '/x' contains modified or untracked files, use --force to delete it"
    assert.equal(
      describeGitFailure('remove', failed(stderr), none),
      'Commit or discard its changes first.',
    )
  })

  it('never passes stderr through', () => {
    const secret = 'fatal: unable to access https://user:ghp_secret@github.com/acme/app.git'
    for (const task of ['inspect', 'create', 'remove'] as const) {
      const message = describeGitFailure(task, failed(secret), none)
      assert.ok(!message.includes('ghp_secret'), message)
      assert.ok(!message.includes('\n'), message)
    }
  })
})

describe('the environment git runs in', () => {
  it('drops the variables that would point git at another repository', () => {
    const env = gitEnvironment({
      PATH: '/usr/bin',
      HOME: '/Users/a',
      GIT_DIR: '/elsewhere/.git',
      GIT_WORK_TREE: '/elsewhere',
      GIT_INDEX_FILE: '/elsewhere/index',
      git_dir: '/windows/spelling',
      GIT_SSH_COMMAND: 'ssh -i key',
    })
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'git_dir']) {
      assert.equal(name in env, false, name)
    }
    assert.deepEqual(
      [env.PATH, env.HOME, env.GIT_SSH_COMMAND],
      ['/usr/bin', '/Users/a', 'ssh -i key'],
    )
  })

  it('never prompts, never takes an optional lock, and answers in English', () => {
    const env = gitEnvironment({ GIT_TERMINAL_PROMPT: '1', LC_ALL: 'de_DE.UTF-8' })
    assert.deepEqual([env.GIT_TERMINAL_PROMPT, env.GIT_OPTIONAL_LOCKS, env.LC_ALL], ['0', '0', 'C'])
  })
})

describe('parseBranchSource', () => {
  it('reads the base from the creation entry', () => {
    assert.equal(parseBranchSource('branch: Created from origin/main'), 'origin/main')
    assert.equal(parseBranchSource('branch: Created from feat/search'), 'feat/search')
  })

  it('drops a full ref prefix', () => {
    assert.equal(parseBranchSource('branch: Created from refs/heads/main'), 'main')
    assert.equal(parseBranchSource('branch: Created from refs/remotes/origin/dev'), 'origin/dev')
  })

  it('is null when git recorded no branch', () => {
    assert.equal(parseBranchSource('branch: Created from HEAD'), null)
    assert.equal(parseBranchSource(`branch: Created from ${SHA}`), null)
    assert.equal(parseBranchSource('branch: Created from HEAD~2'), null)
  })

  it('is null for any other reflog entry', () => {
    assert.equal(parseBranchSource('commit: Fix a bug'), null)
    assert.equal(parseBranchSource(''), null)
  })
})

describe('toWorktree', () => {
  const [, managed] = parseWorktreePorcelain(PORCELAIN)

  it('carries the source branch through as given', () => {
    assert.ok(managed)
    const facts = { isMain: false, roots: [ROOT], dirtyCount: 0 }
    const from = toWorktree(managed, { ...facts, sourceBranch: 'origin/main' })
    assert.equal(from.sourceBranch, 'origin/main')
    assert.equal(toWorktree(managed, { ...facts, sourceBranch: null }).sourceBranch, null)
  })
})
