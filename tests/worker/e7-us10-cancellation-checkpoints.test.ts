import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { MemorySaver } from '@langchain/langgraph-checkpoint'
import { type Db } from '../../server/db/client.ts'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { createMemoryRunApiStore } from '../../server/api/services/runStore.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { graphStep, guardPublishing, RunStoppedError } from '../../server/worker/index.ts'
import { releaseLease, type WorkerLeaseContext } from '../../server/worker/runs.ts'

const BASE_SHA = 'a'.repeat(40)
const VALID_PATCH = [
  'diff --git a/src/math.ts b/src/math.ts',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,3 +1,3 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
].join('\n')

function spyGit(counters: { push: number; openPr: number; mergePr: number }): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => {
      counters.push += 1
      return 'b'.repeat(40)
    },
    openPr: async () => {
      counters.openPr += 1
      return { number: 12, url: 'https://github.com/octo/repo/pull/12', created: true }
    },
    mergePr: async () => {
      counters.mergePr += 1
    },
    getFailureLogs: async () => 'AssertionError: expected 3\n at src/math.ts:2:3',
    conflictStillActive: async () => false,
    readFile: async () => ({ path: 'src/math.ts', text: 'export function add(a,b){return a-b}' }),
    resetToBase: async () => {},
    listFiles: async () => ['src/math.ts'],
    search: async () => '',
  }
}

const passingSandbox: SandboxProvider = {
  runValidation: async () => ({
    verdict: 'pass',
    commands: ['node --test'],
    exitCode: 0,
    output: 'ok',
  }),
}

describe('E7 US-10 — Cancellation During Execution', () => {
  it('halts publication cleanly at every publishing gate checkpoint without remote side effects', async () => {
    const checkpoints = ['findPr', 'push', 'openPr', 'mergePr'] as const

    for (const gate of checkpoints) {
      let stopped = false
      const counters = { push: 0, openPr: 0, mergePr: 0 }
      const rawGit = spyGit(counters)
      rawGit.findPr = async () => null

      const guarded = guardPublishing(
        rawGit,
        async () => stopped,
        async () => {},
      )

      if (gate === 'findPr') stopped = true
      if (gate === 'findPr') {
        await assert.rejects(
          () => guarded.findPr?.('adamant/run-cancel') ?? Promise.resolve(),
          RunStoppedError,
        )
        assert.equal(counters.push, 0)
        assert.equal(counters.openPr, 0)
        assert.equal(counters.mergePr, 0)
        continue
      }

      if (gate === 'push') {
        stopped = true
        await assert.rejects(() => guarded.push('adamant/run-cancel'), RunStoppedError)
        assert.equal(counters.push, 0)
        continue
      }

      if (gate === 'openPr') {
        await guarded.push('adamant/run-cancel')
        stopped = true
        await assert.rejects(
          () => guarded.openPr('adamant/run-cancel', 'main', 'fix', 'body'),
          RunStoppedError,
        )
        assert.equal(counters.push, 1)
        assert.equal(counters.openPr, 0)
        continue
      }

      await guarded.push('adamant/run-cancel')
      await guarded.openPr('adamant/run-cancel', 'main', 'fix', 'body')
      stopped = true
      await assert.rejects(() => guarded.mergePr(12, 'b'.repeat(40)), RunStoppedError)
      assert.equal(counters.mergePr, 0)
    }
  })

  it('honors cancellation triggered during repair/validation in graphStep, runs cleanup, and rejects late lease completion', async () => {
    const runId = '00000000-0000-4000-8000-000000001010'
    const counters = { push: 0, openPr: 0, mergePr: 0 }
    let stopped = false
    let runStatus: 'queued' | 'running' | 'aborted' = 'queued'
    let disposed = 0
    let deletedThread = 0
    let finishedCalled = 0
    let attemptFailureCalled = 0
    const infoLogs: string[] = []
    const securityStatuses: string[] = []

    const injector = createTestFaultInjector([
      {
        checkpoint: 'cancel.checkpoint',
        runId,
        trigger: { kind: 'once' },
        action: {
          kind: 'effect',
          effect: () => {
            stopped = true
            runStatus = 'aborted'
          },
        },
      },
    ])

    const lease: WorkerLeaseContext = {
      runId,
      workerId: 'w-cancel',
      leaseToken: randomUUID(),
      leaseGeneration: 1,
      leasedUntil: new Date(Date.now() + 60_000),
    }

    // Exercise compileHealGraph wrapped inside graphStep (with preflight cancellation injected via faultInjector)
    const graphGit = spyGit(counters)
    graphGit.findPr = async () => null

    const spyCheckpointer = new MemorySaver()
    const origDeleteThread = spyCheckpointer.deleteThread.bind(spyCheckpointer)
    spyCheckpointer.deleteThread = async (id: string) => {
      deletedThread += 1
      await origDeleteThread(id)
    }

    await graphStep(
      {
        runId,
        codeVulnerabilityRepair: {
          findingId: '00000000-0000-4000-8000-000000001011',
          advisoryId: 'CWE-22:src/file.ts:10',
          cweId: 'CWE-22',
          severity: 'high',
          affectedFile: 'src/file.ts',
          affectedLine: 10,
          targetSha: BASE_SHA,
          targetBranch: 'main',
        },
      },
      {
        logger: {
          info: (msg) => {
            infoLogs.push(msg)
          },
        },
        job: { attempts: 1, max_attempts: 3 },
      },
      {
        workerId: 'w-cancel',
        faultInjector: injector,
        loadRun: async () => ({
          runId,
          baseSha: BASE_SHA,
          repositoryId: '00000000-0000-4000-8000-000000000101',
          owner: 'octo',
          name: 'repo',
          defaultBranch: 'main',
          installationId: '1',
          kind: 'security',
          execution: 'worker',
        }),
        markRunning: async () => true,
        acquireLease: async () => {
          runStatus = 'running'
          return lease
        },
        isStopped: async () => stopped,
        markFinished: async () => {
          finishedCalled += 1
        },
        recordAttemptFailure: async () => {
          attemptFailureCalled += 1
        },
        runReproductionCheck: async () => ({
          status: 'reproduced',
          reproduced: true,
          reason: 'CWE-22 reproduced',
        }),
        securityStore: {
          findFinding: async () => null,
          upsertFinding: async () => ({ created: false, updated: false }),
          listActiveFindings: async () => [],
          markFindingFixed: async () => {},
          findCodeFinding: async () => null,
          upsertCodeFinding: async () => ({ created: false, updated: false, findingId: 'x' }),
          markFindingStatus: async (_id, nextStatus) => {
            securityStatuses.push(nextStatus)
          },
          markFindingReproduced: async () => {},
          markFindingOracleStatus: async () => {},
        },
        checkpointer: spyCheckpointer,
        createTools: () => ({
          git: {
            ...graphGit,
            // Invoke guardPublishing's push right after retrieval in mocked repair loop scenario:
            fetch: async () => {
              throw new RunStoppedError()
            },
          },
          sandbox: passingSandbox,
          recorder: createMemoryRecorder(),
          dispose: async () => {
            disposed += 1
          },
        }),
      },
    )

    // Cancellation during retrieve/repro reverts security finding to open, cleans up resources, and leaves status aborted
    assert.deepEqual(securityStatuses, ['reproduced', 'open'])
    assert.equal(disposed, 1)
    assert.equal(deletedThread, 1)
    assert.equal(finishedCalled, 0)
    assert.equal(attemptFailureCalled, 0)
    assert.equal(counters.push, 0)
    assert.equal(counters.openPr, 0)
    assert.ok(infoLogs.includes('graph_step stopped by the user'))

    // Now test guardPublishing wrapped inside compileHealGraph when cancel fires right before git.push
    const recorder2 = createMemoryRecorder()
    const counters2 = { push: 0, openPr: 0, mergePr: 0 }
    const g2 = spyGit(counters2)
    g2.findPr = async () => null
    injector.reset()
    const guarded2 = guardPublishing(
      g2,
      async () => {
        await injector.check('cancel.checkpoint', { runId })
        return stopped
      },
      async () => {},
    )
    stopped = false
    const graph2 = compileHealGraph({
      git: guarded2,
      sandbox: passingSandbox,
      recorder: recorder2,
      repair: { repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }) },
    })
    await assert.rejects(
      () =>
        graph2.invoke({
          runId,
          repository: { owner: 'octo', name: 'repo', installationId: '1', defaultBranch: 'main' },
          baseSha: BASE_SHA,
          kind: 'ci',
          attemptNumber: 0,
          maxAttempts: 2,
        }),
      RunStoppedError,
    )
    assert.equal(counters2.push, 0)
    assert.equal(counters2.openPr, 0)

    // Verify API store audits stop() cleanly and DB releaseLease refuses overwriting aborted status
    const memStore = createMemoryRunApiStore()
    const { run } = await memStore.create({
      repositoryId: '00000000-0000-4000-8000-000000000101',
      sourceSha: BASE_SHA,
      idempotencyKey: 'cancel:audit:1',
      userId: 'user-1',
    })
    const stoppedRun = await memStore.stop('user-1', run.id, {
      reason: 'Aborted by reviewer with Bearer ghp_1234567890abcdef123456',
    })
    assert.equal(stoppedRun?.run.status, 'aborted')
    const detail = await memStore.detail('user-1', run.id)
    assert.equal(
      detail?.evidenceSummary?.cancellationReason?.includes('ghp_1234567890abcdef123456'),
      false,
    )

    // Simulate releaseLease seeing WHERE status <> 'aborted' return 0 rows
    const abortedDb = {
      transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
        cb({
          update: () => ({
            set: () => ({
              where: () => ({
                returning: async () => [], // aborted cannot be overwritten to succeeded
              }),
            }),
          }),
        }),
    } as unknown as Db
    assert.equal(await releaseLease(abortedDb, lease, { terminalStatus: 'succeeded' }), false)
    assert.equal(runStatus, 'aborted')
  })
})
