import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { graphStep, type GraphStepDependencies } from '../../server/worker/index.ts'
import { type WorkerLeaseContext } from '../../server/worker/runs.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const RUN_ID = '00000000-0000-0000-0000-0000000000aa'

/** Any use of it means the run was being repaired or published again. */
const untouchable = new Proxy(
  {},
  {
    get: (_target, name) => () => {
      throw new Error(`repaired again: ${String(name)}`)
    },
  },
)

describe('a run that already opened its pull request', () => {
  it('waits for review on that pull request instead of repairing again', async () => {
    // What a worker that died after opening PR #1 leaves behind: the publication.
    const recorder = createMemoryRecorder()
    await recorder.prPublication({
      prNumber: 1,
      prUrl: 'https://github.com/org/repo/pull/1',
      baseSha: 'b'.repeat(40),
      candidateHash: 'c'.repeat(64),
      headSha: 'd'.repeat(40),
    })
    const lease: WorkerLeaseContext = {
      runId: RUN_ID,
      workerId: 'worker-2',
      leaseToken: 'token-2',
      leaseGeneration: 2,
      leasedUntil: new Date(Date.now() + 60_000),
    }
    const finished: { status: string; reason: string | undefined; lease: unknown }[] = []
    const deps: GraphStepDependencies = {
      loadRun: async () => ({
        runId: RUN_ID,
        baseSha: 'b'.repeat(40),
        repositoryId: 'repo-1',
        owner: 'org',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '123',
        execution: 'worker',
      }),
      acquireLease: async () => lease,
      markRunning: async () => true,
      markFinished: async (_runId, status, reason, context) => {
        finished.push({ status, reason, lease: context })
      },
      createTools: () => ({
        git: untouchable as unknown as GitProvider,
        sandbox: untouchable as unknown as SandboxProvider,
        recorder,
      }),
    }

    await graphStep({ runId: RUN_ID }, { logger: { info: () => {} } }, deps)

    assert.deepEqual(finished, [{ status: 'awaiting_hitl', reason: undefined, lease }])
    assert.deepEqual(recorder.audits, [
      {
        eventType: 'run.awaiting_review',
        payload: { prNumber: 1, reason: 'recovered_after_publication' },
      },
    ])
    assert.equal(recorder.publications.length, 1, 'nothing was published a second time')
  })
})

describe('a run whose earlier attempt opened a pull request it did not record', () => {
  it('waits for review on that pull request instead of pushing a different candidate onto it', async () => {
    const calls: string[] = []
    const git = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async () => {},
      commit: async () => void calls.push('commit'),
      push: async () => {
        calls.push('push')
        return 'f'.repeat(40)
      },
      // Opened by the attempt that died before its publication was written.
      findPr: async () => ({
        number: 7,
        url: 'https://github.com/org/repo/pull/7',
        headSha: 'e'.repeat(40),
        state: 'open' as const,
      }),
      openPr: async () => {
        calls.push('openPr')
        return { number: 8, url: 'https://github.com/org/repo/pull/8' }
      },
      mergePr: async () => void calls.push('mergePr'),
      getFailureLogs: async () => 'failing test logs',
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => false,
    } as GitProvider
    const sandbox = {
      runValidation: async () => ({ verdict: 'pass' as const, commands: [], output: '' }),
    } as SandboxProvider
    const recorder = createMemoryRecorder()
    const finished: string[] = []

    await graphStep(
      { runId: RUN_ID },
      { logger: { info: () => {}, warn: () => {}, error: () => {} } },
      {
        loadRun: async () => ({
          runId: RUN_ID,
          baseSha: 'b'.repeat(40),
          repositoryId: 'repo-1',
          owner: 'org',
          name: 'repo',
          defaultBranch: 'main',
          installationId: '123',
          execution: 'worker',
        }),
        markRunning: async () => true,
        markFinished: async (_runId, status) => void finished.push(status),
        createTools: () => ({ git, sandbox, recorder }),
        repairOptions: { chatModel: new ScriptedDeepModel([finalRepair()]), model: 'gpt-4o' },
      },
    )

    assert.deepEqual(finished, ['awaiting_hitl'])
    assert.deepEqual(calls, [], 'nothing was committed, pushed, opened or merged')
    const review = recorder.audits.find((event) => event.eventType === 'run.awaiting_review')
    assert.equal(review?.payload.prNumber, 7)
    assert.equal(review?.payload.reason, 'recovered_existing_pr')
  })
})
