import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type TaskContext, type WorkflowInput } from '../../server/orchestrator/contract.ts'
import { RepositoryOrchestrator } from '../../server/orchestrator/runtime.ts'
import {
  migrateTestDatabase,
  openTestStore,
  testDatabaseUrl,
  testDirectUrl,
} from './postgres-orchestrator-fixture.ts'

const SHA = 'a'.repeat(40)
const task = (name: string, dependsOn: string[] = []): WorkflowInput['tasks'][number] => ({
  name,
  prompt: `Do ${name}`,
  dependsOn,
  harness: 'fake',
})
const input = (repositoryId: string, key: string, tasks: WorkflowInput['tasks']) => ({
  repositoryId,
  idempotencyKey: key,
  tasks,
})

const waitFor = async (predicate: () => Promise<boolean>, timeout = 5000) => {
  const end = Date.now() + timeout
  while (!(await predicate())) {
    if (Date.now() >= end) throw new Error('Timed out waiting for orchestration state')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('async PostgreSQL repository orchestration', { skip: !testDatabaseUrl }, () => {
  it('persists the selected provider model through task claiming', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-model-choice')
      const runtime = new RepositoryOrchestrator(
        f.store,
        new Map([
          [
            'openrouter',
            {
              async execute(context: TaskContext) {
                assert.equal(context.task.model, 'vendor/chosen')
                assert.equal(context.task.effort, 'high')
                return { summary: 'selected model received', patch: '' }
              },
            },
          ],
        ]),
      )
      const run = await runtime.start(
        input(repo.id, 'model-choice', [
          { ...task('inspect'), harness: 'openrouter', model: 'vendor/chosen', effort: 'high' },
        ]),
        SHA,
      )
      await waitFor(async () => (await f.store.workflow(run.id)).status === 'succeeded')
      const saved = await f.store.tasks(run.id)
      assert.equal(saved[0]?.model, 'vendor/chosen')
      await runtime.stop()
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('validates missing dependencies and cycles before creating a workflow', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-invalid-dag')
      const runtime = new RepositoryOrchestrator(
        f.store,
        new Map([['fake', { execute: async () => ({ summary: 'ok', patch: '' }) }]]),
      )
      await assert.rejects(
        runtime.start(input(repo.id, 'missing', [task('one', ['absent'])]), SHA),
        /Dependencies must exist/,
      )
      await assert.rejects(
        runtime.start(input(repo.id, 'cycle', [task('one', ['two']), task('two', ['one'])]), SHA),
        /Dependencies must exist/,
      )
      assert.deepEqual(await f.store.workflows(repo.id), [])
      await runtime.stop()
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('runs independent fanout concurrently and exposes completed outputs to a join', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-fanout')
      const seen = new Map<string, string[]>()
      const order: string[] = []
      const runtime = new RepositoryOrchestrator(
        f.store,
        new Map([
          [
            'fake',
            {
              async execute(context: TaskContext) {
                order.push(context.task.name)
                seen.set(
                  context.task.name,
                  context.dependencies.map(({ name }) => name),
                )
                return { summary: `result:${context.task.name}`, patch: '' }
              },
            },
          ],
        ]),
        { maxAgents: 3 },
      )
      const workflow = await runtime.start(
        input(repo.id, 'fanout', [task('left'), task('right'), task('join', ['left', 'right'])]),
        SHA,
      )
      await waitFor(async () => (await f.store.workflow(workflow.id)).status === 'succeeded')
      assert.deepEqual(seen.get('join'), ['left', 'right'])
      assert.ok(order.indexOf('left') < order.indexOf('join'))
      assert.ok(order.indexOf('right') < order.indexOf('join'))
      assert.equal(order.at(-1), 'join')
      assert.deepEqual(
        (await f.store.tasks(workflow.id)).map(({ status }) => status),
        ['succeeded', 'succeeded', 'succeeded'],
      )
      await runtime.stop()
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('enforces global and per-repository claim limits', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const one = await f.store.registerRepository('/tmp/adamant-limit-one', 1)
      const two = await f.store.registerRepository('/tmp/adamant-limit-two', 1)
      await f.store.start(input(one.id, 'first', [task('a'), task('b')]), SHA)
      await f.store.start(input(two.id, 'second', [task('c'), task('d')]), SHA)
      const first = await f.store.claim(2)
      const second = await f.store.claim(2)
      assert.ok(first && second)
      assert.notEqual(first.repositoryId, second.repositoryId)
      assert.equal(await f.store.claim(2), null)
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('makes idempotent starts repeatable and rejects conflicting key reuse', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-idempotency')
      const first = await f.store.start(input(repo.id, 'same', [task('a')]), SHA)
      assert.equal(
        (await f.store.start(input(repo.id, 'same', [task('a')]), 'b'.repeat(40))).id,
        first.id,
      )
      await assert.rejects(
        f.store.start(input(repo.id, 'same', [task('different')]), SHA),
        /Idempotency key already used/,
      )
      assert.equal((await f.store.workflows(repo.id)).length, 1)
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('retries failures up to three attempts and then fails the workflow', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-retries')
      const workflow = await f.store.start(input(repo.id, 'retry', [task('a')]), SHA)
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const claimed = await f.store.claim(1, Number.MAX_SAFE_INTEGER)
        assert.ok(claimed)
        await f.store.fail(claimed, new Error('bad'), 1)
        assert.equal(
          (await f.store.workflow(workflow.id)).status,
          attempt === 3 ? 'failed' : 'running',
        )
      }
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('cancels active work and ignores late harness completions', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-cancel')
      let release: ((value: { summary: string; patch: string }) => void) | undefined
      let markStarted: () => void = () => {}
      const started = new Promise<void>((resolve) => {
        markStarted = resolve
      })
      const runtime = new RepositoryOrchestrator(
        f.store,
        new Map([
          [
            'fake',
            {
              execute() {
                markStarted()
                return new Promise<{ summary: string; patch: string }>((resolve) => {
                  release = resolve
                })
              },
            },
          ],
        ]),
      )
      const workflow = await runtime.start(input(repo.id, 'cancel', [task('a')]), SHA)
      await started
      await runtime.cancel(workflow.id)
      release?.({ summary: 'late', patch: '' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal((await f.store.workflow(workflow.id)).status, 'cancelled')
      assert.equal((await f.store.tasks(workflow.id))[0]?.status, 'cancelled')
      await runtime.stop()
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('recovers interrupted host tasks as queued and preserves another host namespace', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    const second = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-recovery')
      const workflow = await f.store.start(input(repo.id, 'recover', [task('a')]), SHA)
      assert.ok(await f.store.claim(1))
      const otherRepo = await second.store.registerRepository('/tmp/adamant-other-host')
      const otherWorkflow = await second.store.start(
        input(otherRepo.id, 'untouched', [task('safe')]),
        SHA,
      )
      await f.store.close()
      const reopened = await openStoreWithHost(f.hostId)
      try {
        assert.equal((await reopened.tasks(workflow.id))[0]?.status, 'queued')
        assert.equal((await second.store.workflow(otherWorkflow.id)).status, 'running')
        assert.deepEqual(await reopened.repositories().then((repos) => repos.map(({ id }) => id)), [
          repo.id,
        ])
      } finally {
        await reopened.close()
      }
    } finally {
      await second.store.close()
      await f.cleanup()
      await second.cleanup()
    }
  })

  it('isolates messages by workflow and redacts secrets', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      const repo = await f.store.registerRepository('/tmp/adamant-messages')
      const one = await f.store.start(
        input(repo.id, 'msg-one', [task('sender'), task('peer')]),
        SHA,
      )
      const two = await f.store.start(input(repo.id, 'msg-two', [task('other')]), SHA)
      const sender = await f.store.claim(1)
      assert.ok(sender)
      // Equal created_at values tie-break by name, so the claim is not the first listed task.
      const peer = (await f.store.tasks(one.id)).find(({ id }) => id !== sender.id)
      const other = (await f.store.tasks(two.id))[0]
      assert.ok(peer && other)
      await assert.rejects(f.store.sendMessage(sender, other.id, 'no'), /active peer/)
      await f.store.sendMessage(sender, peer.id, 'token ghp_abcdefghijklmnopqrstuv')
      assert.doesNotMatch((await f.store.messages(peer.id))[0]?.body ?? '', /ghp_/)
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })

  it('serializes exclusive ownership of a host id', async () => {
    await migrateTestDatabase()
    const f = await openTestStore()
    try {
      await assert.rejects(openStoreWithHost(f.hostId), /already owns this host/)
    } finally {
      await f.store.close()
      await f.cleanup()
    }
  })
})

async function openStoreWithHost(hostId: string) {
  const { PostgresStore } = await import('../../server/orchestrator/store.ts')
  if (!testDatabaseUrl || !testDirectUrl) throw new Error('PostgreSQL test URL is unavailable')
  return PostgresStore.open({
    databaseUrl: testDatabaseUrl,
    directUrl: testDirectUrl,
    hostId,
  })
}
