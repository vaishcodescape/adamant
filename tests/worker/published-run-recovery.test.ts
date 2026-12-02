import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { normalizePatch } from '../../server/agent/patch.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { graphStep, type GraphStepDependencies } from '../../server/worker/index.ts'
import { type HealRun, type WorkerLeaseContext } from '../../server/worker/runs.ts'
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
          kind: 'ci',
          // The lookup only runs once an earlier attempt exists. Without it a first heal
          // would repair, and this pull request would never be noticed.
          previous: {
            attemptNumber: 1,
            patch: 'diff --git a/a.ts b/a.ts\n',
            outcome: 'success',
            reason: null,
          },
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

const PASSING_PATCH = [
  'diff --git a/src/math.ts b/src/math.ts',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,3 +1,3 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  return a + b',
  ' }',
  '',
].join('\n')

const FAILING_LOG = 'AssertionError: expected 3\n    at src/math.ts:2:3'

function resumedRun(previous: NonNullable<HealRun['previous']>): HealRun {
  return {
    runId: RUN_ID,
    baseSha: 'b'.repeat(40),
    repositoryId: 'repo-1',
    owner: 'org',
    name: 'repo',
    defaultBranch: 'main',
    installationId: '123',
    execution: 'worker',
    kind: 'ci',
    previous,
  }
}

describe('a restarted heal whose pull request is already open', () => {
  it('waits for review without repairing or pushing again', async () => {
    const model = new ScriptedDeepModel([])
    const calls: string[] = []
    let lookedUp = ''
    const git = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async () => {
        calls.push('applyPatch')
      },
      commit: async () => {
        calls.push('commit')
      },
      push: async () => {
        calls.push('push')
        return 'f'.repeat(40)
      },
      findPr: async (branch: string) => {
        lookedUp = branch
        return {
          number: 7,
          url: 'https://github.com/org/repo/pull/7',
          headSha: 'e'.repeat(40),
          state: 'open' as const,
        }
      },
      openPr: async () => {
        calls.push('openPr')
        return { number: 8, url: 'https://github.com/org/repo/pull/8', created: true }
      },
      mergePr: async () => {
        calls.push('mergePr')
      },
      getFailureLogs: async () => FAILING_LOG,
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => false,
    } as GitProvider
    const recorder = createMemoryRecorder()
    const finished: string[] = []

    await graphStep(
      { runId: RUN_ID },
      { logger: { info: () => {} } },
      {
        loadRun: async () =>
          resumedRun({
            attemptNumber: 1,
            patch: PASSING_PATCH,
            outcome: 'failed_validation',
            reason: 'sandbox fail',
          }),
        markRunning: async () => true,
        markFinished: async (_runId, status) => {
          finished.push(status)
        },
        createTools: () => ({
          git,
          sandbox: {
            runValidation: async () => {
              calls.push('sandbox')
              return { verdict: 'pass' as const, commands: ['node --test'], output: 'ok' }
            },
          },
          recorder,
        }),
        repairOptions: { chatModel: model, model: 'gpt-4o' },
      },
    )

    assert.deepEqual(finished, ['awaiting_hitl'])
    assert.equal(model.seen.length, 0)
    assert.equal(lookedUp, `adamant/${RUN_ID}`)
    assert.deepEqual(calls, [])
    assert.equal(recorder.publications.length, 0)
    const review = recorder.audits.find((event) => event.eventType === 'run.awaiting_review')
    assert.equal(review?.payload.prNumber, 7)
    assert.equal(review?.payload.reason, 'recovered_existing_pr')
  })

  it('keeps repairing a conflict whose pull request is already open', async () => {
    const model = new ScriptedDeepModel([])
    const git = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async () => {},
      commit: async () => {},
      push: async () => 'f'.repeat(40),
      findPr: async () => ({
        number: 7,
        url: 'https://github.com/org/repo/pull/7',
        headSha: 'e'.repeat(40),
        state: 'open' as const,
      }),
      openPr: async () => ({ number: 8, url: 'https://github.com/org/repo/pull/8', created: true }),
      mergePr: async () => {},
      getFailureLogs: async () => FAILING_LOG,
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => true,
    } as GitProvider

    await assert.rejects(
      () =>
        graphStep(
          { runId: RUN_ID },
          { logger: { info: () => {}, warn: () => {}, error: () => {} } },
          {
            loadRun: async () => ({
              ...resumedRun({
                attemptNumber: 1,
                patch: PASSING_PATCH,
                outcome: 'failed_validation',
                reason: 'sandbox fail',
              }),
              kind: 'conflict',
              conflictRepair: {
                sourceBranch: 'feature',
                sourceSha: 'b'.repeat(40),
                targetBranch: 'main',
                targetSha: 'c'.repeat(40),
              },
            }),
            markRunning: async () => true,
            markFinished: async () => {},
            createTools: () => ({
              git,
              sandbox: {
                runValidation: async () => ({
                  verdict: 'pass' as const,
                  commands: ['node --test'],
                  output: 'ok',
                }),
              },
              recorder: createMemoryRecorder(),
            }),
            repairOptions: { chatModel: model, model: 'gpt-4o' },
          },
        ),
      /Empty model script/,
    )
    assert.equal(model.seen.length, 1)
  })
})

describe('a restarted heal whose sandbox passed before a pull request existed', () => {
  it('retests that patch and opens the pull request without another repair', async () => {
    const model = new ScriptedDeepModel([])
    const calls: string[] = []
    let applied = ''
    const git = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async (patch: string) => {
        applied = patch
        calls.push('applyPatch')
      },
      commit: async () => {
        calls.push('commit')
      },
      push: async () => {
        calls.push('push')
        return 'f'.repeat(40)
      },
      findPr: async () => null,
      openPr: async () => {
        calls.push('openPr')
        return { number: 9, url: 'https://github.com/org/repo/pull/9', created: true }
      },
      mergePr: async () => {
        calls.push('mergePr')
      },
      getFailureLogs: async () => FAILING_LOG,
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => false,
    } as GitProvider
    const recorder = createMemoryRecorder()
    const finished: string[] = []

    await graphStep(
      { runId: RUN_ID },
      { logger: { info: () => {}, warn: () => {}, error: () => {} } },
      {
        loadRun: async () =>
          resumedRun({
            attemptNumber: 1,
            patch: PASSING_PATCH,
            outcome: 'success',
            reason: null,
          }),
        markRunning: async () => true,
        markFinished: async (_runId, status) => {
          finished.push(status)
        },
        createTools: () => ({
          git,
          sandbox: {
            runValidation: async () => {
              calls.push('sandbox')
              return {
                verdict: 'pass' as const,
                commands: ['node --test'],
                exitCode: 0,
                output: 'ok',
              }
            },
          },
          recorder,
        }),
        repairOptions: { chatModel: model, model: 'gpt-4o' },
      },
    )

    assert.equal(model.seen.length, 0)
    assert.equal(applied, normalizePatch(PASSING_PATCH))
    assert.deepEqual(calls, ['applyPatch', 'sandbox', 'commit', 'push', 'openPr', 'mergePr'])
    assert.equal(recorder.sandboxes[0]?.verdict, 'pass')
    assert.equal(recorder.publications.length, 1)
    assert.equal(
      recorder.audits.some((event) => event.eventType === 'run.candidate_resumed'),
      true,
    )
    assert.deepEqual(finished, ['succeeded'])
  })

  it('does not open a pull request when that same patch fails the sandbox again', async () => {
    const model = new ScriptedDeepModel([])
    const calls: string[] = []
    const recorder = createMemoryRecorder()
    const finished: string[] = []
    const git = {
      fetch: async () => {},
      checkout: async () => {},
      applyPatch: async () => {
        calls.push('applyPatch')
      },
      commit: async () => {
        calls.push('commit')
      },
      push: async () => {
        calls.push('push')
        return 'f'.repeat(40)
      },
      findPr: async () => null,
      openPr: async () => {
        calls.push('openPr')
        return { number: 9, url: 'https://github.com/org/repo/pull/9', created: true }
      },
      mergePr: async () => {
        calls.push('mergePr')
      },
      getFailureLogs: async () => FAILING_LOG,
      readFile: async () => null,
      resetToBase: async () => {},
      listFiles: async () => [],
      search: async () => '',
      conflictStillActive: async () => false,
    } as GitProvider

    await assert.rejects(
      () =>
        graphStep(
          { runId: RUN_ID },
          { logger: { info: () => {}, warn: () => {}, error: () => {} } },
          {
            loadRun: async () =>
              resumedRun({
                attemptNumber: 1,
                patch: PASSING_PATCH,
                outcome: 'success',
                reason: null,
              }),
            markRunning: async () => true,
            markFinished: async (_runId, status) => {
              finished.push(status)
            },
            createTools: () => ({
              git,
              sandbox: {
                runValidation: async () => {
                  calls.push('sandbox')
                  return {
                    verdict: 'fail' as const,
                    commands: ['node --test'],
                    exitCode: 1,
                    output: 'still failing',
                  }
                },
              },
              recorder,
            }),
            repairOptions: { chatModel: model, model: 'gpt-4o' },
          },
        ),
      /Empty model script/,
    )

    assert.deepEqual(calls, ['applyPatch', 'sandbox'])
    assert.equal(recorder.publications.length, 0)
    assert.deepEqual(finished, ['failed'])
  })
})
