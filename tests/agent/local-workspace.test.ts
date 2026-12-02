import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { LocalGitWorkspaceManager } from '../../server/agent/local-workspace.ts'
import { LocalGitProvider } from '../../server/agent/local-git-provider.ts'
import { checkCodexAuth } from '../../server/agent/local-codex.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function jwt(exp: number, email = 'user@example.com', plan = 'plus'): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const payload = {
    exp,
    email,
    'https://api.openai.com/auth': { chatgpt_plan_type: plan },
  }
  return `${part({ alg: 'none' })}.${part(payload)}.`
}

describe('LocalGitWorkspaceManager', () => {
  it('creates an isolated detached worktree and cleans it up', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'adamant-wt-test-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'worktrees')

    try {
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      git(repoPath, 'config', 'user.email', 'test@example.com')
      git(repoPath, 'config', 'user.name', 'Tester')
      await writeFile(path.join(repoPath, 'file.txt'), 'version 1\n')
      git(repoPath, 'add', '.')
      git(repoPath, 'commit', '-qm', 'initial commit')
      const sourceSha = git(repoPath, 'rev-parse', 'HEAD')

      const manager = new LocalGitWorkspaceManager(workspaceRoot)
      const validated = await manager.validateRepository(repoPath)
      assert.ok(validated)

      const runId = 'test-run-123'
      const worktreePath = await manager.createWorktree({
        repoPath,
        runId,
        sourceSha,
        workspaceRoot,
      })

      assert.equal(worktreePath, path.join(workspaceRoot, runId))
      const wtHead = git(worktreePath, 'rev-parse', 'HEAD')
      assert.equal(wtHead, sourceSha)

      // Confirm worktree HEAD is detached (symbolic-ref exits with 1)
      const abbrev = git(worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD')
      assert.equal(abbrev, 'HEAD')

      // Remove worktree
      await manager.removeWorktree(repoPath, worktreePath)
      await assert.rejects(async () => {
        git(worktreePath, 'status')
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects path traversal attempts in runId', async () => {
    const manager = new LocalGitWorkspaceManager()
    await assert.rejects(async () => {
      await manager.createWorktree({
        repoPath: process.cwd(),
        runId: '../sneaky',
        sourceSha: 'a'.repeat(40),
      })
    }, /Invalid run ID/)
  })
})

describe('LocalGitProvider', () => {
  it('handles applyPatch, commit, resetToBase, and readFile in a worktree', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'adamant-provider-test-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'worktrees')

    try {
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      git(repoPath, 'config', 'user.email', 'test@example.com')
      git(repoPath, 'config', 'user.name', 'Tester')
      await writeFile(path.join(repoPath, 'greeting.txt'), 'hello world\n')
      git(repoPath, 'add', '.')
      git(repoPath, 'commit', '-qm', 'initial')
      const baseSha = git(repoPath, 'rev-parse', 'HEAD')

      const manager = new LocalGitWorkspaceManager(workspaceRoot)
      const worktreePath = await manager.createWorktree({
        repoPath,
        runId: 'provider-run',
        sourceSha: baseSha,
        workspaceRoot,
      })

      const provider = new LocalGitProvider({
        worktreePath,
        repoPath,
        baseSha,
        failureLogs: 'Error: expected greeting to match',
      })

      // Test failure logs
      assert.equal(await provider.getFailureLogs(), 'Error: expected greeting to match')

      // Test readFile
      const file = await provider.readFile('greeting.txt')
      assert.ok(file)
      assert.equal(file.text, 'hello world\n')

      // Path traversal in readFile returns null
      assert.equal(await provider.readFile('../repo/greeting.txt'), null)

      // Test applyPatch
      const patch = `--- a/greeting.txt\n+++ b/greeting.txt\n@@ -1 +1 @@\n-hello world\n+hello adamant\n`
      await provider.applyPatch(patch)

      const modified = await provider.readFile('greeting.txt')
      assert.equal(modified?.text, 'hello adamant\n')

      // Test commit and push
      await provider.commit('fix greeting')
      const headSha = await provider.push('adamant/test')
      assert.match(headSha, /^[0-9a-f]{40}$/)
      assert.notEqual(headSha, baseSha)

      // Test openPr
      const pr = await provider.openPr('adamant/test', 'main', 'Fix greeting', 'PR body')
      assert.equal(pr.number, 0)
      assert.equal(provider.published?.title, 'Fix greeting')

      // Test resetToBase
      await provider.resetToBase()
      const reset = await provider.readFile('greeting.txt')
      assert.equal(reset?.text, 'hello world\n')

      await manager.removeWorktree(repoPath, worktreePath)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('commits in a repository that sets no identity of its own', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'adamant-provider-identity-'))
    const repoPath = path.join(root, 'repo')
    const workspaceRoot = path.join(root, 'worktrees')

    try {
      // Like most checkouts: the name and email live only in the global config, which
      // the provider's git hides.
      await mkdir(repoPath)
      git(repoPath, 'init', '-q')
      await writeFile(path.join(repoPath, 'greeting.txt'), 'hello world\n')
      git(repoPath, 'add', '.')
      git(
        repoPath,
        '-c',
        'user.name=Tester',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-qm',
        'a',
      )
      const baseSha = git(repoPath, 'rev-parse', 'HEAD')

      const manager = new LocalGitWorkspaceManager(workspaceRoot)
      const worktreePath = await manager.createWorktree({
        repoPath,
        runId: 'identity-run',
        sourceSha: baseSha,
        workspaceRoot,
      })
      const provider = new LocalGitProvider({ worktreePath, repoPath, baseSha })

      await writeFile(path.join(worktreePath, 'greeting.txt'), 'hello adamant\n')
      await provider.commit('fix greeting')

      assert.equal(
        git(worktreePath, 'log', '-1', '--format=%an <%ae>'),
        'adamant[bot] <adamant[bot]@users.noreply.github.com>',
      )
      await manager.removeWorktree(repoPath, worktreePath)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('checkCodexAuth', () => {
  it('reports missing_cli when binary is not found', async () => {
    const res = await checkCodexAuth({
      PATH: '',
      // A path that is not there, so a Codex installed on this machine is not found instead.
      ADAMANT_CODEX_CLI: path.join(os.tmpdir(), 'adamant-no-such-codex'),
    })
    assert.equal(res.status, 'missing_cli')
    assert.ok(res.reason?.includes('not installed'))
  })

  it('reports signed_out when auth.json is absent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'))
    const mockBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(mockBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(mockBin, 0o755).catch(() => {})
    try {
      const res = await checkCodexAuth(
        { ADAMANT_CODEX_CLI: mockBin, CODEX_HOME: dir },
        Date.now(),
        async () => false,
      )
      assert.equal(res.status, 'signed_out')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('asks the CLI when the login is kept in the OS keychain, not auth.json', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'))
    const mockBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(mockBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(mockBin, 0o755).catch(() => {})
    const asked: string[] = []
    try {
      const res = await checkCodexAuth(
        { ADAMANT_CODEX_CLI: mockBin, CODEX_HOME: dir },
        Date.now(),
        async (binary) => {
          asked.push(binary)
          return true
        },
      )
      assert.equal(res.status, 'authenticated')
      assert.deepEqual(asked, [mockBin])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports expired when session token is expired', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'))
    const mockBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(mockBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(mockBin, 0o755).catch(() => {})
    await writeFile(
      path.join(dir, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: { access_token: jwt(1_000), account_id: 'acc_123' },
      }),
    )
    try {
      const res = await checkCodexAuth(
        {
          ADAMANT_CODEX_CLI: mockBin,
          CODEX_HOME: dir,
        },
        1_700_000_000_000,
      )
      assert.equal(res.status, 'expired')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not treat an API key in auth.json as a subscription login', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'))
    const mockBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(mockBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(mockBin, 0o755).catch(() => {})
    await writeFile(
      path.join(dir, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'sk-not-a-subscription' }),
    )
    try {
      const res = await checkCodexAuth({
        ADAMANT_CODEX_CLI: mockBin,
        CODEX_HOME: dir,
        OPENAI_API_KEY: 'sk-not-a-subscription',
      })
      assert.equal(res.status, 'signed_out')
      assert.equal((res as unknown as Record<string, unknown>).plan, undefined)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports authenticated when subscription is active without exposing token', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'))
    const mockBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await writeFile(mockBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(mockBin, 0o755).catch(() => {})
    const token = jwt(4_000_000_000, 'dev@company.com', 'pro')
    await writeFile(
      path.join(dir, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: { access_token: token, account_id: 'acc_456' },
      }),
    )
    try {
      const res = await checkCodexAuth(
        {
          ADAMANT_CODEX_CLI: mockBin,
          CODEX_HOME: dir,
        },
        1_700_000_000_000,
      )
      assert.equal(res.status, 'authenticated')
      assert.equal(res.email, 'dev@company.com')
      assert.equal(res.plan, 'ChatGPT pro')
      // Ensure token itself is not returned in the check
      assert.equal((res as unknown as Record<string, unknown>).token, undefined)
      assert.equal((res as unknown as Record<string, unknown>).access_token, undefined)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
