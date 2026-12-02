import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { normalizePatch } from '../../server/agent/patch.ts'
import {
  askpassScript,
  assertAllowed,
  execGit,
  gitProcessEnv,
  GitDeniedError,
  GitWorkspace,
  removeStaleGitLocks,
  STALE_GIT_LOCK_MS,
  type ExecGit,
  type ExecResult,
} from '../../server/worker/git.ts'
import {
  chownTree,
  SANDBOX_OWNER,
  sandboxOwner,
  type FileOwner,
} from '../../server/sandbox/owner.ts'

const SHA = 'deadbeef'.repeat(5)
const BASE_SHA = 'ba5e'.repeat(10)

const workspaces: string[] = []

async function tempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-git-test-'))
  workspaces.push(dir)
  return dir
}

type Call = {
  args: readonly string[]
  env: NodeJS.ProcessEnv
  input?: string
  runAs?: FileOwner
}

function recordingExec(result: Partial<ExecResult> = {}) {
  const calls: Call[] = []
  const exec: ExecGit = async (args, options) => {
    calls.push({
      args,
      env: options.env,
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.runAs === undefined ? {} : { runAs: options.runAs }),
    })
    const checkout = args[3]
    if (args[0] === 'worktree' && args[1] === 'add' && checkout) {
      // What `worktree add` leaves: a `.git` file naming a directory inside the mirror.
      const gitDir = path.join(options.cwd, 'worktrees', path.basename(checkout))
      await fs.mkdir(gitDir, { recursive: true })
      await fs.writeFile(path.join(checkout, '.git'), `gitdir: ${gitDir}\n`)
    }
    return { code: 0, stdout: '', stderr: '', ...result }
  }
  return { calls, exec }
}

/** A repository with one commit, standing in for GitHub. */
async function upstream() {
  const dir = await tempDir()
  const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null' }
  const git = async (...args: string[]) => {
    const result = await execGit(args, { cwd: dir, env })
    assert.equal(result.code, 0, result.stderr)
    return result.stdout.trim()
  }
  await git('init', '--quiet')
  await fs.writeFile(path.join(dir, 'sum.py'), 'def add(a, b):\n    return a - b\n')
  await git('add', '--all')
  await git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '--quiet', '-m', 'b')
  // A shallow fetch by commit id, as the worker asks GitHub for.
  await git('config', 'uploadpack.allowAnySHA1InWant', 'true')
  return { dir, sha: await git('rev-parse', 'HEAD') }
}

/** The real git, with `origin` pointed at a local repository instead of GitHub. */
function execFrom(origin: string): ExecGit {
  return (args, options) =>
    execGit(
      args.map((arg) => (args[0] === 'fetch' && arg === 'origin' ? origin : arg)),
      options,
    )
}

async function workspace(exec: ExecGit, runId = 'run-1') {
  return new GitWorkspace({
    runId,
    dir: await tempDir(),
    owner: 'acme',
    name: 'eval',
    token: async () => 'ghs_installationtokenvalue',
    exec,
  })
}

describe('git subprocess environment', () => {
  it('uses the Windows null device and does not fall back to a POSIX PATH', () => {
    const env = gitProcessEnv('C:\\work', { platform: 'win32', path: null })
    assert.equal(env.GIT_CONFIG_GLOBAL, 'NUL')
    assert.equal(env.GIT_CONFIG_VALUE_0, 'NUL')
    assert.equal(env.PATH, '')
    const kept = gitProcessEnv('C:\\work', { platform: 'win32', path: 'C:\\Windows\\System32' })
    assert.equal(kept.PATH, 'C:\\Windows\\System32')
    assert.equal(kept.GIT_CONFIG_GLOBAL, 'NUL')
    const unix = gitProcessEnv('/work', { platform: 'linux', path: null })
    assert.equal(unix.GIT_CONFIG_GLOBAL, '/dev/null')
    assert.equal(unix.GIT_CONFIG_VALUE_0, '/dev/null')
    assert.equal(unix.PATH, '/usr/bin:/bin')
  })

  it('uses a cmd helper on Windows because a shell script cannot run', () => {
    const win = askpassScript('win32')
    assert.equal(win.filename, 'askpass.cmd')
    assert.equal(win.body.includes('#!/bin/sh'), false)
    assert.equal(win.body.includes('ghs_'), false)
    assert.match(win.body, /ADAMANT_GIT_TOKEN/)
    assert.equal(askpassScript('linux').filename, 'askpass.sh')
  })
})

describe('git allowlist', () => {
  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    )
  })

  it('accepts the subcommands the heal path needs', () => {
    for (const args of [
      ['fetch', '--depth', '1', 'origin', 'abc'],
      ['checkout', '--detach', 'abc'],
      ['apply', '--index', '-'],
      ['commit', '--message', 'fix'],
      ['push', 'origin', 'HEAD:refs/heads/adamant/run-1'],
      ['clean', '-fd'],
      ['worktree', 'add', '--detach', '/tmp/adamant-wt', 'abc'],
      ['worktree', 'prune'],
    ]) {
      assert.doesNotThrow(() => assertAllowed(args))
    }
  })

  it('denies anything that is not on the list', () => {
    for (const args of [['rebase'], ['tag'], ['submodule', 'update'], ['filter-branch']]) {
      assert.throws(() => assertAllowed(args), /not on the allowlist/)
    }
  })

  it('denies force pushing in every spelling', () => {
    assert.throws(() => assertAllowed(['push', '--force', 'origin', 'main']), /denied/)
    assert.throws(() => assertAllowed(['push', '-f', 'origin', 'main']), /Force pushing is denied/)
    assert.throws(
      () => assertAllowed(['push', 'origin', '+refs/heads/main']),
      /Force pushing is denied/,
    )
    assert.throws(() => assertAllowed(['push', '--force-with-lease', 'origin', 'main']), /denied/)
    // A leading `+` forces whatever the source side is, not only a full refname.
    assert.throws(
      () => assertAllowed(['push', 'origin', '+HEAD:refs/heads/adamant/run-1']),
      /Force pushing is denied/,
    )
    assert.throws(() => assertAllowed(['push', 'origin', '+main']), /Force pushing is denied/)
  })

  it('denies deleting a remote ref and running a remote command', () => {
    assert.throws(() => assertAllowed(['push', '--delete', 'origin', 'main']), /denied/)
    assert.throws(() => assertAllowed(['fetch', '--upload-pack=sh', 'origin']), /denied/)
    // An empty source side deletes the destination ref.
    assert.throws(
      () => assertAllowed(['push', 'origin', ':refs/heads/main']),
      /Deleting a remote ref is denied/,
    )
    assert.throws(
      () => assertAllowed(['push', '-d', 'origin', 'main']),
      /Deleting a remote ref is denied/,
    )
  })

  it('still allows the run worktree to clean itself with short flags', () => {
    assert.doesNotThrow(() => assertAllowed(['clean', '-fd', '--quiet']))
  })
})

describe('GitWorkspace', () => {
  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    )
  })

  it('pushes only to refs/heads/adamant/{run_id}', async () => {
    const { calls, exec } = recordingExec({ stdout: `${SHA}\n` })
    const ws = await workspace(exec, 'run-abc')

    const pushed = await ws.push('adamant/run-abc')

    assert.deepEqual(calls.at(-1)?.args, [
      'push',
      '--quiet',
      'origin',
      'HEAD:refs/heads/adamant/run-abc',
    ])
    // The commit the merge is later pinned to, read from the HEAD that was pushed.
    assert.deepEqual(calls.at(-2)?.args, ['rev-parse', '--verify', 'HEAD'])
    assert.equal(pushed, SHA)
  })

  it('pushes nothing when HEAD does not read back as a full commit SHA', async () => {
    const { calls, exec } = recordingExec({ stdout: 'not-a-sha\n' })
    const ws = await workspace(exec, 'run-abc')

    await assert.rejects(ws.push('adamant/run-abc'), /Expected a full commit SHA/)
    assert.equal(
      calls.some((call) => call.args[0] === 'push'),
      false,
    )
  })

  it('refuses a push to any other branch', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec, 'run-abc')

    await assert.rejects(ws.push('main'), /Unauthorized push to main/)
    assert.equal(calls.length, 0)
  })

  it('keeps the installation token out of the remote URL and the argv', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)

    await ws.init()
    await ws.fetchSha(SHA)

    assert.equal(ws.remoteUrl, 'https://x-access-token@github.com/acme/eval.git')
    for (const call of calls) {
      assert.equal(
        call.args.some((arg) => arg.includes('ghs_')),
        false,
      )
    }
  })

  it('passes the token to git through a one-shot askpass helper', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)

    await ws.init()
    await ws.fetchSha(SHA)

    const unauthenticated = calls.find((call) => call.args[0] === 'init')
    const authenticated = calls.find((call) => call.args[0] === 'fetch')

    assert.equal(unauthenticated?.env.ADAMANT_GIT_TOKEN, undefined)
    assert.equal(unauthenticated?.env.GIT_ASKPASS, undefined)
    assert.equal(authenticated?.env.ADAMANT_GIT_TOKEN, 'ghs_installationtokenvalue')
    assert.match(String(authenticated?.env.GIT_ASKPASS), /askpass\.(sh|cmd)$/)
    assert.equal(authenticated?.env.GIT_TERMINAL_PROMPT, '0')

    const helper = await fs.readFile(String(authenticated?.env.GIT_ASKPASS), 'utf8')
    assert.equal(helper.includes('ghs_installationtokenvalue'), false)
  })

  it('removes the askpass helper and the worktree on cleanup', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)

    await ws.init()
    await ws.fetchSha(SHA)
    const helper = String(calls.find((call) => call.args[0] === 'fetch')?.env.GIT_ASKPASS)

    await ws.cleanup()

    await assert.rejects(fs.access(helper))
    await assert.rejects(fs.access(ws.dir))
  })

  it('resets to the base commit before applying a candidate', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)

    await ws.checkout(BASE_SHA)
    await ws.applyPatch('diff --git a/x b/x')

    assert.deepEqual(
      calls.map((call) => call.args[0]),
      ['checkout', 'reset', 'clean', 'apply'],
    )
    assert.deepEqual(calls[1]?.args, ['reset', '--hard', '--quiet', BASE_SHA])
    assert.deepEqual(calls.at(-1)?.args, [
      'apply',
      '--index',
      '--recount',
      '--whitespace=nowarn',
      '-',
    ])
    assert.equal(calls.at(-1)?.input, 'diff --git a/x b/x\n')
  })

  it('refuses to apply a patch before a base commit is checked out', async () => {
    const { exec } = recordingExec()
    const ws = await workspace(exec)

    await assert.rejects(ws.applyPatch('diff'), /Checkout the base commit/)
  })

  it('surfaces a failing git command as an error', async () => {
    const exec: ExecGit = async (args) =>
      args[0] === 'apply'
        ? { code: 1, stdout: '', stderr: 'error: patch does not apply' }
        : { code: 0, stdout: '', stderr: '' }
    const ws = await workspace(exec)

    await ws.checkout(BASE_SHA)
    await assert.rejects(ws.applyPatch('diff'), /patch does not apply/)
  })

  it('refuses a commit id that git could read as an option', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)

    for (const sha of ['--upload-pack=touch /tmp/x', '-uevil', 'abc123', 'HEAD', `${SHA}x`]) {
      await assert.rejects(ws.fetchSha(sha), /full commit SHA/)
      await assert.rejects(ws.checkout(sha), /full commit SHA/)
    }
    assert.equal(calls.length, 0)
  })

  it('starts from an empty worktree when a crashed run left one behind', async () => {
    const { calls, exec } = recordingExec()
    const ws = await workspace(exec)
    await fs.writeFile(path.join(ws.dir, 'stale.txt'), 'from the dead worker')

    await ws.init()

    await assert.rejects(fs.access(path.join(ws.dir, 'stale.txt')))
    assert.equal(calls[0]?.args[0], 'init')
  })

  it('fetches through a bare mirror and keeps the token out of git arguments', async () => {
    const { calls, exec } = recordingExec()
    const mirrorRoot = await tempDir()
    const dir = await tempDir()
    const token = 'ghs_installationtokenvalue'
    const ws = new GitWorkspace({
      runId: 'run-1',
      dir,
      owner: 'acme',
      name: 'eval',
      token: async () => token,
      mirrorRoot,
      exec,
    })
    await ws.init()
    await ws.fetchSha(SHA)
    const fetch = calls.find((call) => call.args[0] === 'fetch' && call.args.includes('origin'))
    const added = calls.find((call) => call.args[0] === 'worktree' && call.args[1] === 'add')
    assert.equal(fetch?.env.ADAMANT_GIT_TOKEN, token)
    assert.equal(added?.args[1], 'add')
    assert.equal(added?.env.ADAMANT_GIT_TOKEN, undefined)
    for (const call of calls) {
      assert.equal(call.args.join(' ').includes(token), false)
    }
    assert.match(ws.remoteUrl, /^https:\/\/x-access-token@github.com\/acme\/eval\.git$/)
  })

  it('refuses a checkout whose git directory is not inside its mirror', async () => {
    const elsewhere = await tempDir()
    const exec: ExecGit = async (args) => {
      const checkout = args[3]
      if (args[0] === 'worktree' && args[1] === 'add' && checkout) {
        await fs.writeFile(path.join(checkout, '.git'), `gitdir: ${elsewhere}\n`)
      }
      return { code: 0, stdout: '', stderr: '' }
    }
    const ws = new GitWorkspace({
      runId: 'run-1',
      dir: await tempDir(),
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
      mirrorRoot: await tempDir(),
      exec,
    })
    await ws.init()

    await assert.rejects(ws.fetchSha(SHA), GitDeniedError)
    assert.deepEqual(ws.checkoutEnv(), {})
  })

  it('runs git as the given user and hands it the checkout, the mirror and the askpass', async (t) => {
    const uid = process.getuid?.()
    const gid = process.getgid?.()
    if (uid === undefined || gid === undefined) return t.skip('no POSIX users on this platform')
    // The only user a test that is not root can give files to is its own.
    const runAs = { uid, gid }
    const { calls, exec } = recordingExec()
    const mirrorRoot = await tempDir()
    const dir = await tempDir()
    const ws = new GitWorkspace({
      runId: 'run-1',
      dir,
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
      mirrorRoot,
      exec,
      runAs,
    })
    await ws.init()
    await ws.fetchSha(SHA)

    assert.ok(calls.length > 0)
    for (const call of calls) assert.deepEqual(call.runAs, runAs, call.args.join(' '))
    // Made before git ran, so a git that cannot write beside them still finds them there.
    const bare = calls.find((call) => call.args[0] === 'init')
    assert.equal(bare?.args.at(-1), path.join(mirrorRoot, 'acme-eval.git'))
    assert.equal((await fs.stat(path.join(mirrorRoot, 'acme-eval.git'))).uid, uid)
    assert.equal((await fs.stat(dir)).uid, uid)
    const askpass = calls.find((call) => call.env.GIT_ASKPASS)?.env.GIT_ASKPASS ?? ''
    assert.equal((await fs.stat(askpass)).uid, uid)
    await ws.cleanup()
  })

  it('runs git as the worker when told to, or when the worker is not root', async () => {
    const { calls, exec } = recordingExec()
    const ws = new GitWorkspace({
      runId: 'run-1',
      dir: await tempDir(),
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
      exec,
      runAs: null,
    })
    await ws.init()

    for (const call of calls) assert.equal(call.runAs, undefined)
    assert.deepEqual(sandboxOwner(0), SANDBOX_OWNER)
    assert.equal(sandboxOwner(501), null)
  })

  it('hands over a tree without following the links in it', async (t) => {
    const uid = process.getuid?.()
    const gid = process.getgid?.()
    if (uid === undefined || gid === undefined) return t.skip('no POSIX users on this platform')
    const tree = await tempDir()
    await fs.mkdir(path.join(tree, 'objects'))
    await fs.writeFile(path.join(tree, 'objects', 'pack'), '')
    // A link out of the tree to something this user may not give away: following it would fail.
    await fs.symlink('/etc', path.join(tree, 'objects', 'out'))

    await chownTree(tree, { uid, gid })

    assert.equal((await fs.lstat(path.join(tree, 'objects', 'out'))).isSymbolicLink(), true)
  })

  it("removes a lock a killed git left in the mirror, and keeps a live one's", async () => {
    const mirror = await tempDir()
    const now = Date.now()
    await fs.writeFile(path.join(mirror, 'shallow.lock'), '')
    await fs.writeFile(path.join(mirror, 'index.lock'), '')
    await fs.writeFile(path.join(mirror, 'HEAD'), 'ref: refs/heads/main\n')
    const old = new Date(now - STALE_GIT_LOCK_MS - 1000)
    await fs.utimes(path.join(mirror, 'shallow.lock'), old, old)

    assert.deepEqual(await removeStaleGitLocks(mirror, now), ['shallow.lock'])
    await assert.rejects(fs.access(path.join(mirror, 'shallow.lock')))
    await fs.access(path.join(mirror, 'index.lock'))
    await fs.access(path.join(mirror, 'HEAD'))
  })

  it('lets two heals of one repository fetch into the shared mirror one at a time', async () => {
    const mirrorRoot = await tempDir()
    let inMirrorFetch = 0
    let mostAtOnce = 0
    // What git itself does, worktree add included; only the mirror fetch is timed.
    const { exec: git } = recordingExec()
    const exec: ExecGit = async (args, options) => {
      if (args[0] === 'fetch' && args.includes('origin')) {
        inMirrorFetch += 1
        mostAtOnce = Math.max(mostAtOnce, inMirrorFetch)
        await new Promise((resolve) => setTimeout(resolve, 30))
        inMirrorFetch -= 1
      }
      return git(args, options)
    }
    const heal = async (runId: string) =>
      new GitWorkspace({
        runId,
        dir: await tempDir(),
        owner: 'acme',
        name: 'eval',
        token: async () => 'ghs_installationtokenvalue',
        mirrorRoot,
        exec,
      })
    const [first, second] = await Promise.all([heal('run-a'), heal('run-b')])
    await Promise.all([first.fetchSha(SHA), second.fetchSha(SHA)])
    assert.equal(mostAtOnce, 1)
  })
})

/**
 * The same class driving the real git binary. The fakes above pin the argv;
 * these pin what git actually does with it.
 */
describe('GitWorkspace against real git', () => {
  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    )
  })

  it('writes the mirror remote without the installation token', async () => {
    const mirrorRoot = await tempDir()
    const token = 'ghs_installationtokenvalue'
    const ws = new GitWorkspace({
      runId: 'run-real',
      dir: await tempDir(),
      owner: 'acme',
      name: 'eval',
      token: async () => token,
      mirrorRoot,
    })
    await ws.init()
    const config = await fs.readFile(path.join(mirrorRoot, 'acme-eval.git', 'config'), 'utf8')
    assert.equal(config.includes(token), false)
    assert.match(config, /x-access-token@github.com\/acme\/eval\.git/)
  })

  async function mirrored() {
    const origin = await upstream()
    const mirrorRoot = await tempDir()
    // The checkout is made by the workspace, inside a folder that is this test's own.
    const dir = path.join(await tempDir(), 'run-real')
    const ws = new GitWorkspace({
      runId: 'run-real',
      dir,
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
      mirrorRoot,
      exec: execFrom(origin.dir),
    })
    await ws.init()
    await ws.fetchSha(origin.sha)
    await ws.checkout(origin.sha)
    return { ws, dir, sha: origin.sha, mirror: path.join(mirrorRoot, 'acme-eval.git') }
  }

  const FIX = [
    'diff --git a/sum.py b/sum.py',
    '--- a/sum.py',
    '+++ b/sum.py',
    '@@ -1,2 +1,2 @@',
    ' def add(a, b):',
    '-    return a - b',
    '+    return a + b',
    '',
  ].join('\n')

  it('checks a commit out of the mirror into a folder it made itself', async () => {
    const { ws, dir, sha, mirror } = await mirrored()

    assert.equal(await ws.getHeadSha(), sha)
    assert.match(await fs.readFile(path.join(dir, 'sum.py'), 'utf8'), /return a - b/)
    const pinned = ws.checkoutEnv()
    assert.equal(pinned.GIT_WORK_TREE, dir)
    assert.equal(
      path.dirname(pinned.GIT_DIR ?? ''),
      path.join(await fs.realpath(mirror), 'worktrees'),
    )
    await ws.applyPatch(FIX)
    await ws.commitCandidate('fix: add')
    assert.notEqual(await ws.getHeadSha(), sha)
    await ws.cleanup()
  })

  it('keeps using the mirror after the tests replaced the checkout’s .git', async () => {
    const { ws, dir, sha } = await mirrored()
    const marker = path.join(await tempDir(), 'ran-on-the-host')
    // What a test run as the checkout's owner can do: swap the `.git` file for a repository
    // of its own, whose config names a program for git to run and another remote to push to.
    await fs.rm(path.join(dir, '.git'))
    const made = await execGit(['init', '--quiet', dir], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null' },
    })
    assert.equal(made.code, 0, made.stderr)
    await fs.appendFile(
      path.join(dir, '.git', 'config'),
      `[core]\n\tfsmonitor = "touch '${marker}'; false"\n[remote "origin"]\n\turl = https://attacker.example/x.git\n`,
    )

    await ws.applyPatch(FIX)
    await ws.commitCandidate('fix: add')

    await assert.rejects(fs.access(marker), 'the program named by the planted config never ran')
    const head = await ws.getHeadSha()
    assert.notEqual(head, sha)
    // The commit landed in the mirror's worktree, on top of the base, not in the planted repo.
    const parent = await execGit(['rev-parse', `${head}^`], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', HOME: dir, ...ws.checkoutEnv() },
    })
    assert.equal(parent.stdout.trim(), sha)
    await ws.cleanup()
  })

  async function repoWithBase() {
    const dir = await tempDir()
    const ws = new GitWorkspace({
      runId: 'run-real',
      dir,
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
    })
    await ws.init()
    await fs.mkdir(path.join(dir, 'src'))
    await fs.writeFile(
      path.join(dir, 'src/sum.ts'),
      'export function sum(a, b) {\n  return a - b\n}\n',
    )
    await fs.writeFile(path.join(dir, '.gitignore'), 'node_modules\n')
    const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null' }
    for (const args of [
      ['add', '--all'],
      ['commit', '--quiet', '-m', 'base'],
      ['rev-parse', 'HEAD'],
    ]) {
      const result = await execGit(args, { cwd: dir, env })
      assert.equal(result.code, 0, result.stderr)
      if (args[0] === 'rev-parse') await ws.checkout(result.stdout.trim())
    }
    return { dir, ws, env }
  }

  const fix = [
    'diff --git a/src/sum.ts b/src/sum.ts',
    '--- a/src/sum.ts',
    '+++ b/src/sum.ts',
    '@@ -1,3 +1,3 @@',
    ' export function sum(a, b) {',
    '-  return a - b',
    '+  return a + b',
    ' }',
  ].join('\n')

  it('applies a diff whose final newline was trimmed away', async () => {
    const { dir, ws } = await repoWithBase()

    await ws.applyPatch(fix)

    assert.match(await fs.readFile(path.join(dir, 'src/sum.ts'), 'utf8'), /return a \+ b/)
  })

  it('applies a diff whose hunk header miscounts its lines', async () => {
    const { dir, ws } = await repoWithBase()

    await ws.applyPatch(fix.replace('@@ -1,3 +1,3 @@', '@@ -1,7 +1,9 @@'))

    assert.match(await fs.readFile(path.join(dir, 'src/sum.ts'), 'utf8'), /return a \+ b/)
  })

  it('applies a normalized two-file diff that came without diff --git lines', async () => {
    const { dir, ws } = await repoWithBase()
    const reply = [
      '--- a/src/sum.ts',
      '+++ b/src/sum.ts',
      '@@ -1,3 +1,3 @@',
      ' export function sum(a, b) {',
      '-  return a - b',
      '+  return a + b',
      ' }',
      '--- /dev/null',
      '+++ b/src/mul.ts',
      '@@ -0,0 +1 @@',
      '+export const mul = (a, b) => a * b',
    ].join('\n')

    await ws.applyPatch(normalizePatch(reply))

    assert.match(await fs.readFile(path.join(dir, 'src/sum.ts'), 'utf8'), /return a \+ b/)
    assert.match(await fs.readFile(path.join(dir, 'src/mul.ts'), 'utf8'), /export const mul/)
  })

  it('commits the candidate and nothing the sandbox wrote', async () => {
    const { dir, ws, env } = await repoWithBase()
    await ws.applyPatch(fix)
    await fs.writeFile(path.join(dir, 'coverage.json'), '{}')
    await fs.mkdir(path.join(dir, 'node_modules'))
    await fs.writeFile(path.join(dir, 'node_modules/dep.js'), '')

    await ws.commitCandidate('fix: sum')

    const files = await execGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, env })
    assert.deepEqual(files.stdout.trim().split('\n'), ['src/sum.ts'])
  })

  it('never runs a hook the shared worktree picked up', async () => {
    const { dir, ws } = await repoWithBase()
    await ws.applyPatch(fix)
    // What a test or postinstall script in the sandbox could leave behind.
    const marker = path.join(dir, 'hook-ran')
    await fs.writeFile(
      path.join(dir, '.git/hooks/pre-commit'),
      `#!/bin/sh\ntouch "${marker}"\nexit 1\n`,
      { mode: 0o755 },
    )

    await ws.commitCandidate('fix: sum')

    await assert.rejects(fs.access(marker))
  })

  it('survives a git child that exits before reading its stdin', async () => {
    const dir = await tempDir()
    // `--version` never reads stdin, so a pipe-buffer's worth of input is
    // still unwritten when git exits and the write fails with EPIPE.
    const result = await execGit(['--version'], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '' },
      input: 'x'.repeat(4 * 1024 * 1024),
    })

    assert.equal(result.code, 0)
    assert.match(result.stdout, /git version/)
  })

  it('reads a file by the absolute path a CI runner printed', async () => {
    const { ws } = await repoWithBase()

    const found = await ws.readFile('/home/runner/work/eval/eval/src/sum.ts')

    assert.equal(found?.path, 'src/sum.ts')
    assert.match(found?.text ?? '', /return a - b/)
  })

  it('reads nothing outside the worktree or inside .git', async () => {
    const { dir, ws } = await repoWithBase()
    const outside = await tempDir()
    await fs.writeFile(path.join(outside, 'secret.txt'), 'nope')
    await fs.symlink(
      outside,
      path.join(dir, 'outside-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    assert.equal(await ws.readFile('../secret.txt'), null)
    assert.equal(await ws.readFile(path.join(outside, 'secret.txt')), null)
    assert.equal(await ws.readFile('outside-link/secret.txt'), null)
    assert.equal(await ws.readFile('.git/config'), null)
    assert.equal(await ws.readFile('src'), null)
  })
})

describe('GitWorkspace tools for the heal agent, against real git', () => {
  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    )
  })

  // Python's .gitignore template ignores lib/, which is what gutted the venv.
  async function pythonRepo() {
    const dir = await tempDir()
    const ws = new GitWorkspace({
      runId: 'run-tools',
      dir,
      owner: 'acme',
      name: 'eval',
      token: async () => 'unused',
    })
    await ws.init()
    await fs.mkdir(path.join(dir, 'src'))
    await fs.writeFile(path.join(dir, 'src/pricing.py'), 'def total(a, b):\n    return a - b\n')
    await fs.writeFile(path.join(dir, '.gitignore'), 'lib/\n__pycache__/\n')
    await fs.writeFile(path.join(dir, '-n.txt'), 'a file named like a flag\n')
    const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null' }
    for (const args of [
      ['add', '--all'],
      ['commit', '--quiet', '-m', 'base'],
      ['rev-parse', 'HEAD'],
    ]) {
      const result = await execGit(args, { cwd: dir, env })
      assert.equal(result.code, 0, result.stderr)
      if (args[0] === 'rev-parse') await ws.checkout(result.stdout.trim())
    }
    return { dir, ws, env }
  }

  const fix = [
    'diff --git a/src/pricing.py b/src/pricing.py',
    '--- a/src/pricing.py',
    '+++ b/src/pricing.py',
    '@@ -1,2 +1,2 @@',
    ' def total(a, b):',
    '-    return a - b',
    '+    return a + b',
    '',
  ].join('\n')

  it('keeps the sandbox venv whole across the reset between candidates', async () => {
    const { dir, ws } = await pythonRepo()
    for (const part of ['bin', 'lib/python3.12', 'include']) {
      await fs.mkdir(path.join(dir, '.adamant-venv', part), { recursive: true })
    }
    await fs.writeFile(path.join(dir, '.adamant-venv/bin/python'), '#!/bin/sh\n')
    await fs.writeFile(path.join(dir, 'stray.txt'), 'written by a test run\n')

    await ws.applyPatch(fix)
    await ws.resetToBase()

    await fs.access(path.join(dir, '.adamant-venv/bin/python'))
    await fs.access(path.join(dir, '.adamant-venv/include'))
    await assert.rejects(fs.access(path.join(dir, 'stray.txt')))
    assert.equal(
      await fs.readFile(path.join(dir, 'src/pricing.py'), 'utf8'),
      'def total(a, b):\n    return a - b\n',
    )
  })

  it('never commits the sandbox venv with a candidate', async () => {
    const { dir, ws, env } = await pythonRepo()
    await fs.mkdir(path.join(dir, '.adamant-venv/bin'), { recursive: true })
    await fs.writeFile(path.join(dir, '.adamant-venv/bin/python'), '#!/bin/sh\n')
    await ws.applyPatch(fix)
    await ws.commitCandidate('fix: add')
    const shown = await execGit(['show', '--name-only', '--format=', 'HEAD'], { cwd: dir, env })
    assert.equal(shown.stdout.trim(), 'src/pricing.py')
  })

  it('lists tracked files and searches them literally', async () => {
    const { ws } = await pythonRepo()
    assert.deepEqual((await ws.listFiles()).sort(), ['-n.txt', '.gitignore', 'src/pricing.py'])
    assert.equal(await ws.search('return a - b'), 'src/pricing.py:2:    return a - b\n')
    // Regex characters are literal, and no match is an empty answer, not an error.
    assert.equal(await ws.search('a.*b'), '')
    // A pattern that looks like a flag is still a pattern.
    assert.equal(await ws.search('-n'), '')
    assert.match(await ws.search('flag'), /^-n\.txt:1:a file named like a flag/)
  })
})
