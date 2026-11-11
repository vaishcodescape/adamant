import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { GitWorkspace, execGit } from '../../server/worker/git.ts'
import { type ConflictRepair } from '@adamant/contract'

const git = (cwd: string, args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'adamant-conflict-'))
  const repo = path.join(root, 'repo')
  await mkdir(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Test'])
  git(repo, ['config', 'user.email', 'test@example.test'])
  await writeFile(path.join(repo, 'math.ts'), 'export const value = 1\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'base'])
  git(repo, ['checkout', '-qb', 'feature'])
  await writeFile(path.join(repo, 'math.ts'), 'export const value = 2\n')
  git(repo, ['commit', '-qam', 'feature'])
  const sourceSha = git(repo, ['rev-parse', 'HEAD'])
  git(repo, ['checkout', '-q', 'main'])
  await writeFile(path.join(repo, 'math.ts'), 'export const value = 3\n')
  git(repo, ['commit', '-qam', 'main change'])
  const targetSha = git(repo, ['rev-parse', 'HEAD'])
  const repair: ConflictRepair = {
    prNumber: 7,
    sourceBranch: 'feature',
    targetBranch: 'main',
    sourceSha,
    targetSha,
  }
  const workspace = new GitWorkspace({
    runId: 'conflict-test',
    owner: 'acme',
    name: 'repo',
    dir: path.join(root, 'work'),
    token: async () => 'test-only',
    exec: (args, options) =>
      execGit(
        args.map((arg) => (args[0] === 'fetch' && arg === 'origin' ? repo : arg)),
        options,
      ),
  })
  return { root, repo, repair, workspace }
}

describe('conflict repair workspace', () => {
  it('validates a real three-way snapshot, removes markers and publishes clean merge ancestry', async () => {
    const f = await fixture()
    try {
      await f.workspace.init()
      await f.workspace.fetchConflictHistory(f.repair)
      await f.workspace.checkout(f.repair.sourceSha)
      await f.workspace.prepareConflictSnapshot(f.repair)
      const before = await readFile(path.join(f.workspace.dir, 'math.ts'), 'utf8')
      assert.match(before, /<<<<<<< /)
      await assert.rejects(f.workspace.assertConflictResolved(), /Conflict markers remain/)
      const snapshot = git(f.workspace.dir, ['rev-parse', 'HEAD'])
      const lines = before.trimEnd().split('\n')
      const patch = [
        'diff --git a/math.ts b/math.ts',
        '--- a/math.ts',
        '+++ b/math.ts',
        `@@ -1,${lines.length} +1 @@`,
        ...lines.map((line) => `-${line}`),
        '+export const value = 5',
        '',
      ].join('\n')
      await f.workspace.applyPatch(patch)
      await f.workspace.assertConflictResolved()
      await f.workspace.commitCandidate('Resolve conflict without losing either branch')
      assert.equal(
        await readFile(path.join(f.workspace.dir, 'math.ts'), 'utf8'),
        'export const value = 5\n',
      )
      const parents = git(f.workspace.dir, ['show', '-s', '--format=%P', 'HEAD']).split(' ')
      assert.deepEqual(parents, [f.repair.sourceSha, f.repair.targetSha])
      assert.ok(
        !git(f.workspace.dir, ['rev-list', 'HEAD']).split('\n').includes(snapshot),
        'private marker snapshot must never enter published ancestry',
      )
      assert.equal(
        git(f.workspace.dir, ['merge-tree', '--write-tree', 'HEAD', f.repair.targetSha]).length,
        40,
      )
      await assert.rejects(f.workspace.push('feature'), /Unauthorized push/)
    } finally {
      await f.workspace.cleanup()
      await rm(f.root, { recursive: true, force: true })
    }
  })

  it('refuses a repair if the recorded heads no longer conflict', async () => {
    const f = await fixture()
    try {
      await f.workspace.init()
      await f.workspace.fetchConflictHistory(f.repair)
      await f.workspace.checkout(f.repair.sourceSha)
      await assert.rejects(
        f.workspace.prepareConflictSnapshot({ ...f.repair, targetSha: f.repair.sourceSha }),
        /no longer has merge conflicts/,
      )
    } finally {
      await f.workspace.cleanup()
      await rm(f.root, { recursive: true, force: true })
    }
  })
})
