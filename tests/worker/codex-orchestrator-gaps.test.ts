import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { promisify } from 'node:util'
import { CodexRpcProcess } from '../../server/orchestrator/codex-rpc.ts'
import {
  LocalWorkbench,
  createTaskWorkspace,
  repositoryHead,
} from '../../server/orchestrator/repository.ts'
import { defaultMaxAgents, localHostSettings } from '../../server/orchestrator/settings.ts'

const exec = promisify(execFile)

async function initTempRepo(prefix: string): Promise<{ dir: string; sha: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  await exec('git', ['init'], { cwd: dir })
  await exec('git', ['config', 'user.email', 'test@adamant.local'], { cwd: dir })
  await exec('git', ['config', 'user.name', 'Adamant Test'], { cwd: dir })
  await writeFile(
    path.join(dir, 'src.ts'),
    'export const token = "ghp_secretValue12345678901234567890"\n',
  )
  await exec('git', ['add', 'src.ts'], { cwd: dir })
  await exec('git', ['commit', '-m', 'init'], { cwd: dir })
  const sha = await repositoryHead(dir)
  return { dir, sha }
}

describe('server/orchestrator repository and LocalWorkbench white-box coverage', () => {
  it('searches tracked files, redacts secrets, handles missing grep matches, and blocks mutations', async () => {
    const { dir, sha } = await initTempRepo('adamant-wb-repo-')
    const ac = new AbortController()
    try {
      const wb = new LocalWorkbench(dir, sha, ac.signal)
      const files = await wb.listFiles()
      assert.deepEqual(files, ['src.ts'])

      const hit = await wb.search('token')
      assert.match(hit, /src\.ts:1:/)
      assert.doesNotMatch(hit, /ghp_secretValue/)

      const miss = await wb.search('DEFINITELY_NOT_IN_REPO_XYZ')
      assert.equal(miss, '')

      const read = await wb.readFile('src.ts')
      assert.ok(read)
      assert.doesNotMatch(read.text, /ghp_secretValue/)
      assert.equal(await wb.readFile('missing.ts'), null)

      await assert.rejects(() => wb.readFile('../etc/passwd'), /Repository-relative paths only/)
      await assert.rejects(() => wb.readFile('-flag'), /Repository-relative paths only/)
      await assert.rejects(() => wb.applyPatch(), /applying changes requires validation/)
      await wb.resetToBase()

      const workRoot = path.join(dir, '.worktrees')
      const wt1 = await createTaskWorkspace(dir, workRoot, 'task-1', sha, ac.signal)
      const wt2 = await createTaskWorkspace(dir, workRoot, 'task-1', sha, ac.signal)
      assert.equal(wt1, wt2)
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('rejects repositoryHead when a directory has no HEAD commit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'adamant-empty-repo-'))
    try {
      await exec('git', ['init'], { cwd: dir })
      await assert.rejects(() => repositoryHead(dir))
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })
})

describe('server/orchestrator settings white-box coverage', () => {
  it('computes defaultMaxAgents bounds across core and memory capacities', () => {
    assert.equal(defaultMaxAgents(2, 4 * 1024 ** 3), 1)
    assert.equal(defaultMaxAgents(8, 16 * 1024 ** 3), 2)
    assert.equal(defaultMaxAgents(32, 128 * 1024 ** 3), 4)
  })

  it('loads localHostSettings, creates and reuses persistent host-id, and validates paths/DB', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'adamant-host-settings-'))
    try {
      await assert.rejects(
        () => localHostSettings({ DATABASE_URL: 'postgres://localhost/db' }, 'relative/dir'),
        /must be an absolute path/,
      )
      await assert.rejects(() => localHostSettings({}, dir), /NEON_DATABASE_URL is required/)

      const first = await localHostSettings(
        {
          NEON_DATABASE_URL: 'postgres://user:pass@localhost:5432/adamant',
          ADAMANT_LOCAL_MAX_AGENTS: '2',
          ADAMANT_LOCAL_TASK_TIMEOUT_MS: '60000',
          ADAMANT_USER_ID: '11111111-1111-4111-8111-111111111111',
        },
        dir,
      )
      assert.equal(first.maxAgents, 2)
      assert.equal(first.taskTimeoutMs, 60_000)
      assert.equal(first.userId, '11111111-1111-4111-8111-111111111111')
      assert.equal(first.workspaceRoot, path.join(dir, 'worktrees'))

      const second = await localHostSettings(
        { DATABASE_URL: 'postgres://user:pass@localhost:5432/adamant' },
        dir,
      )
      assert.equal(second.hostId, first.hostId)
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })
})

describe('CodexRpcProcess defensive edge cases', () => {
  it('validates timeout bounds, redacts JSON-RPC error responses, and closes cleanly', async () => {
    assert.throws(
      () =>
        new CodexRpcProcess(
          { executable: process.execPath, args: ['-e', ''], requestTimeoutMs: 0 },
          { notification: async () => {}, request: async () => ({}), failure: () => {} },
        ),
      /1 to 60000 ms/,
    )

    const script = [
      'let buf = ""',
      'process.stdin.setEncoding("utf8")',
      'process.stdin.on("data", (c) => {',
      '  buf += c',
      '  for (const line of buf.split("\\n")) {',
      '    if (!line.trim()) continue',
      '    const msg = JSON.parse(line)',
      '    if (msg.method === "initialize") {',
      '      process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32000, message: "secret ghp_abcdefghijklmnopqrstuvwx123456 failed" } }) + "\\n")',
      '    }',
      '  }',
      '  buf = ""',
      '})',
    ].join('\n')

    const failures: Error[] = []
    const rpc = new CodexRpcProcess(
      { executable: process.execPath, args: ['-e', script], requestTimeoutMs: 5000 },
      {
        notification: async () => {},
        request: async () => ({}),
        failure: (err) => failures.push(err),
      },
    )

    try {
      await assert.rejects(
        () => rpc.initialize(),
        (err: Error) => {
          assert.doesNotMatch(err.message, /ghp_abcdefghijklmnopqrstuvwx123456/)
          assert.match(err.message, /failed/)
          return true
        },
      )
    } finally {
      await rpc.close()
      assert.ok(failures.length >= 1)
    }
  })

  it('rejects requests cleanly when requestTimeoutMs expires', async () => {
    const rpc = new CodexRpcProcess(
      {
        executable: process.execPath,
        args: ['-e', 'process.stdin.resume()'],
        requestTimeoutMs: 50,
      },
      { notification: async () => {}, request: async () => ({}), failure: () => {} },
    )
    try {
      await assert.rejects(() => rpc.initialize(), /response timed out/)
    } finally {
      await rpc.close()
    }
  })
})
