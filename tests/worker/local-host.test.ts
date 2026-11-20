import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { type AgentHarness, type TaskContext } from '../../server/orchestrator/contract.ts'
import { createLocalHost } from '../../server/orchestrator/host.ts'
import { migrateTestDatabase, testDatabaseUrl } from './postgres-orchestrator-fixture.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
function makeRepository(root: string) {
  const directory = path.join(root, 'repository')
  mkdirSync(directory)
  git(directory, 'init', '-q')
  git(directory, 'config', 'user.email', 'local-host-test@example.com')
  git(directory, 'config', 'user.name', 'Local Host Test')
  writeFileSync(path.join(directory, 'README.md'), 'test repository\n')
  git(directory, 'add', '.')
  git(directory, 'commit', '-qm', 'initial')
  return directory
}
const input = (repositoryId: string, idempotencyKey: string, names: string[]) => ({
  method: 'start',
  input: {
    repositoryId,
    idempotencyKey,
    tasks: names.map((name) => ({ name, prompt: name, harness: 'fake' })),
  },
})
function deferredHarness() {
  const starts: { task: TaskContext['task']; signal: AbortSignal }[] = []
  const release = new Map<string, () => void>()
  const harness: AgentHarness = {
    execute(context) {
      starts.push({ task: context.task, signal: context.signal })
      return new Promise((resolve, reject) => {
        release.set(context.task.id, () => resolve({ summary: 'done', patch: '' }))
        context.signal.addEventListener('abort', () => reject(context.signal.reason), {
          once: true,
        })
      })
    },
  }
  return { starts, release, harness }
}
async function fixture(harnesses?: ReadonlyMap<string, AgentHarness>) {
  if (!testDatabaseUrl) throw new Error('PostgreSQL test URL is unavailable')
  const root = mkdtempSync(path.join(os.tmpdir(), 'adamant-postgres-host-'))
  const directory = makeRepository(root)
  const hostId = randomUUID()
  const host = await createLocalHost({
    databaseUrl: testDatabaseUrl,
    directUrl: process.env.ADAMANT_TEST_DIRECT_URL ?? testDatabaseUrl,
    hostId,
    workspaceRoot: path.join(root, 'workspaces'),
    ...(harnesses ? { harnesses } : {}),
  })
  return {
    root,
    directory,
    hostId,
    host,
    async close() {
      await host.stop()
      rmSync(root, { recursive: true, force: true })
      const { Client } = await import('pg')
      const client = new Client({ connectionString: testDatabaseUrl })
      await client.connect()
      try {
        await client.query(
          `DELETE FROM orchestrator.events e USING orchestrator.workflows w, orchestrator.repositories r WHERE e.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.messages m USING orchestrator.workflows w, orchestrator.repositories r WHERE m.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.dependencies d USING orchestrator.tasks t, orchestrator.workflows w, orchestrator.repositories r WHERE (d.task_id=t.id OR d.dependency_id=t.id) AND t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.tasks t USING orchestrator.workflows w, orchestrator.repositories r WHERE t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.workflows w USING orchestrator.repositories r WHERE w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query('DELETE FROM orchestrator.repositories WHERE host_id=$1', [hostId])
        await client.query('DELETE FROM orchestrator.hosts WHERE id=$1', [hostId])
      } finally {
        await client.end()
      }
    },
  }
}
const waitFor = async (predicate: () => Promise<boolean>) => {
  const deadline = Date.now() + 5000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for host state')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('async PostgreSQL local host', { skip: !testDatabaseUrl }, () => {
  it('registers and persists repository settings across host restart', async () => {
    await migrateTestDatabase()
    const f = await fixture(new Map())
    try {
      const registered = (await f.host.request({
        method: 'register',
        directory: f.directory,
        maxAgents: 3,
      })) as { id: string; path: string; maxAgents: number; paused: boolean }
      assert.equal(registered.path, realpathSync.native(f.directory))
      assert.equal(registered.maxAgents, 3)
      assert.equal(registered.paused, false)
      const configured = (await f.host.request({
        method: 'configure',
        repositoryId: registered.id,
        settings: { maxAgents: 1, paused: true },
      })) as typeof registered
      assert.equal(configured.maxAgents, 1)
      assert.equal(configured.paused, true)
      await f.host.stop()
      const reopened = await createLocalHost({
        databaseUrl: testDatabaseUrl as string,
        directUrl: process.env.ADAMANT_TEST_DIRECT_URL ?? (testDatabaseUrl as string),
        hostId: f.hostId,
        workspaceRoot: path.join(f.root, 'workspaces'),
        harnesses: new Map(),
      })
      try {
        assert.deepEqual(await reopened.request({ method: 'repositories' }), [configured])
      } finally {
        await reopened.stop()
      }
    } finally {
      await f.close()
    }
  })

  it('holds paused tasks and resumes them after configuration changes', async () => {
    await migrateTestDatabase()
    const fake = deferredHarness()
    const f = await fixture(new Map([['fake', fake.harness]]))
    try {
      const repo = (await f.host.request({ method: 'register', directory: f.directory })) as {
        id: string
      }
      await f.host.request({
        method: 'configure',
        repositoryId: repo.id,
        settings: { paused: true },
      })
      const workflow = (await f.host.request(input(repo.id, 'paused-run', ['one']))) as {
        id: string
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(fake.starts.length, 0)
      await f.host.request({
        method: 'configure',
        repositoryId: repo.id,
        settings: { paused: false },
      })
      await waitFor(async () => fake.starts.length === 1)
      fake.release.get(fake.starts[0]?.task.id ?? '')?.()
      await waitFor(
        async () =>
          (
            (await f.host.request({
              method: 'snapshot',
              runId: workflow.id,
              includeOutputs: false,
            })) as { workflow: { status: string } }
          ).workflow.status === 'succeeded',
      )
    } finally {
      await f.close()
    }
  })

  it('returns metadata snapshots, pages task outputs, and rejects oversized audit payloads', async () => {
    await migrateTestDatabase()
    const f = await fixture(
      new Map([
        [
          'fake',
          { execute: async () => ({ summary: 'S'.repeat(12000), patch: 'P'.repeat(3000) }) },
        ],
      ]),
    )
    try {
      const repo = (await f.host.request({ method: 'register', directory: f.directory })) as {
        id: string
      }
      const workflow = (await f.host.request(input(repo.id, 'snapshot', ['one']))) as { id: string }
      await waitFor(
        async () =>
          (
            (await f.host.request({ method: 'snapshot', runId: workflow.id })) as {
              workflow: { status: string }
            }
          ).workflow.status === 'succeeded',
      )
      const snapshot = (await f.host.request({
        method: 'snapshot',
        runId: workflow.id,
        includeOutputs: false,
      })) as {
        tasks: Record<string, unknown>[]
        events: { sequence: number }[]
        nextSequence: number
      }
      assert.equal('output' in (snapshot.tasks[0] ?? {}), false)
      assert.equal(snapshot.nextSequence, snapshot.events.at(-1)?.sequence)
      const page = (await f.host.request({
        method: 'task',
        runId: workflow.id,
        taskId: String(snapshot.tasks[0]?.id),
        offset: 0,
        length: 8000,
      })) as { content: string; nextOffset: number | null }
      assert.equal(page.content.length, 8000)
      assert.equal(page.nextOffset, 8000)
      await assert.rejects(
        f.host.request({
          method: 'audit',
          runId: workflow.id,
          payload: { large: 'x'.repeat(20000) },
        }),
        /Unknown|payload|discriminator/i,
      )
    } finally {
      await f.close()
    }
  })

  it('stops idempotently, aborts active work, and rejects subsequent requests', async () => {
    await migrateTestDatabase()
    const fake = deferredHarness()
    const f = await fixture(new Map([['fake', fake.harness]]))
    try {
      const repo = (await f.host.request({ method: 'register', directory: f.directory })) as {
        id: string
      }
      await f.host.request(input(repo.id, 'stop', ['one']))
      await waitFor(async () => fake.starts.length === 1)
      await Promise.all([f.host.stop(), f.host.stop()])
      assert.equal(fake.starts[0]?.signal.aborted, true)
      await assert.rejects(f.host.request({ method: 'status' }), /stopping/)
    } finally {
      await f.close()
    }
  })
})
