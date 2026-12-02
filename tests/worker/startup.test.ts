import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MemorySaver } from '@langchain/langgraph-checkpoint'
import {
  type GitProvider,
  type SandboxOutcome,
  type SandboxProvider,
} from '../../server/agent/deps.ts'
import { createMemoryLimitStore } from '../../server/agent/providers/limits.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'
import {
  drainExpiredOAuthStates,
  graphStep,
  MAX_HEAL_DEFERRALS,
  readConcurrency,
  readSandboxCacheMaxAgeMs,
  readSandboxCacheRoot,
  readWorkerDatabaseUrl,
  readWorkspaceRoot,
  syncStep,
  type GraphStepDependencies,
} from '../../server/worker/index.ts'
import { type FinishedStatus, type HealRun } from '../../server/worker/runs.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const git = {
  fetch: async () => {},
  checkout: async () => {},
  applyPatch: async () => {},
  commit: async () => {},
  push: async () => 'ab12'.repeat(10),
  openPr: async () => ({ number: 1, url: 'https://github.com/acme/demo/pull/1' }),
  mergePr: async () => {},
  getFailureLogs: async () => 'Error: boom at src/app.ts:10',
  readFile: async () => null,
  resetToBase: async () => {},
  listFiles: async () => [],
  search: async () => '',
  conflictStillActive: async () => {
    throw new Error('conflictStillActive is not supported for this test double')
  },
} as GitProvider

const sandbox = {
  runValidation: async () => ({
    verdict: 'pass' as const,
    commands: ['pnpm test'],
    output: 'ok',
  }),
} as SandboxProvider

function recordingClient() {
  const client = new ScriptedDeepModel([finalRepair()])
  return { calls: client.seen, client }
}

function deps(overrides: Partial<GraphStepDependencies> = {}): GraphStepDependencies {
  return {
    loadRun: async () => ({
      runId: 'run-1',
      baseSha: 'abc',
      repositoryId: 'repo-1',
      owner: 'acme',
      name: 'demo',
      defaultBranch: 'main',
      installationId: '99',
    }),
    markRunning: async () => true,
    markFinished: async () => {},
    createTools: () => ({ git, sandbox, recorder: createMemoryRecorder() }),
    ...overrides,
  }
}

describe('worker', () => {
  it('invokes the primary Deep Agents graph with thread_id set to the run', async () => {
    const { calls, client } = recordingClient()
    const checkpointer = new MemorySaver()
    const seen: string[] = []
    let finished: FinishedStatus | undefined

    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        markRunning: async () => {
          seen.push('running')
          return true
        },
        markFinished: async (_runId, status) => {
          finished = status
        },
        repairOptions: { chatModel: client, model: 'gpt-6' },
        checkpointer,
      }),
    )

    assert.equal(finished, 'succeeded')
    assert.deepEqual(seen, ['running'])
    assert.equal(calls.length, 1)
    // Checkpoints hold source excerpts and nothing resumes from them, so they go with the attempt.
    assert.equal(checkpointer.storage['run-1'], undefined)
  })

  it('does not call the model when the run is missing', async () => {
    const { calls, client } = recordingClient()
    await assert.rejects(
      () =>
        graphStep(
          { runId: 'missing' },
          { logger: { info: () => {} } },
          deps({
            loadRun: async () => null,
            repairOptions: { chatModel: client, model: 'gpt-6' },
          }),
        ),
      /graph_step run not found: missing/,
    )
    assert.equal(calls.length, 0)
  })

  it('ends a manual-mode run awaiting review, with its PR open and unmerged', async () => {
    const { client } = recordingClient()
    let finished: FinishedStatus | undefined
    const merged: number[] = []
    const asked: string[] = []
    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        markFinished: async (_runId, status) => {
          finished = status
        },
        autoMerge: async (runId) => {
          asked.push(runId)
          return false
        },
        createTools: () => ({
          git: {
            ...git,
            mergePr: async (prNumber) => {
              merged.push(prNumber)
            },
          },
          sandbox,
          recorder: createMemoryRecorder(),
        }),
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )
    assert.equal(finished, 'awaiting_hitl')
    assert.deepEqual(asked, ['run-1'])
    assert.deepEqual(merged, [])
  })

  it('skips the GitHub sync quietly when the App is not configured', async () => {
    const lines: string[] = []
    await syncStep(
      { logger: { info: (message) => lines.push(message) } },
      {
        github: null,
        store: {
          transaction: async () => {
            throw new Error('should not be called')
          },
          upsertInstallation: async () => 'i',
          upsertRepository: async () => 'r',
          createQueuedRun: async () => null,
          recordAudit: async () => {},
          awaitingReview: async () => [],
          finishReview: async () => false,
        },
      },
    )
    assert.deepEqual(lines, [])
  })

  it('publishes nothing for a heal stopped from the app', async () => {
    const { client } = recordingClient()
    const published: string[] = []
    const watchedGit = {
      ...git,
      push: async () => {
        published.push('push')
        return 'ab12'.repeat(10)
      },
      openPr: async () => {
        published.push('openPr')
        return { number: 1, url: 'https://github.com/acme/demo/pull/1' }
      },
      mergePr: async () => {
        published.push('mergePr')
      },
    }
    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        isStopped: async () => true,
        createTools: () => ({ git: watchedGit, sandbox, recorder: createMemoryRecorder() }),
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )
    assert.deepEqual(published, [])
  })

  it('does not start a second graph when the run is no longer queued', async () => {
    const { calls, client } = recordingClient()
    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        markRunning: async () => false,
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )
    assert.equal(calls.length, 0)
  })

  it('reclaims a running run after a transient first-attempt failure', async () => {
    const { client } = recordingClient()
    const retryFlags: boolean[] = []
    const noted: string[] = []
    let runStatus: 'queued' | 'running' | FinishedStatus = 'queued'
    let finished: FinishedStatus | undefined
    let fetchAttempts = 0
    const retryingGit = {
      ...git,
      fetch: async () => {
        fetchAttempts += 1
        if (fetchAttempts === 1) throw new Error('transient GitHub failure')
      },
    }
    const retryDeps = deps({
      markRunning: async (_runId, retry) => {
        retryFlags.push(retry)
        if (runStatus === 'queued' || (retry && runStatus === 'running')) {
          runStatus = 'running'
          return true
        }
        return false
      },
      markFinished: async (_runId, status) => {
        runStatus = status
        finished = status
      },
      recordAttemptFailure: async (_runId, attempt, reason) => {
        noted.push(`${attempt}: ${reason}`)
      },
      createTools: () => ({
        git: retryingGit,
        sandbox,
        recorder: createMemoryRecorder(),
      }),
      repairOptions: { chatModel: client, model: 'gpt-6' },
    })

    await assert.rejects(
      () =>
        graphStep(
          { runId: 'run-1' },
          { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 } },
          retryDeps,
        ),
      /transient GitHub failure/,
    )
    assert.equal(runStatus, 'running')

    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} }, job: { attempts: 2, max_attempts: 3 } },
      retryDeps,
    )

    assert.deepEqual(retryFlags, [false, true])
    assert.equal(finished, 'succeeded')
    // The feed hears about the attempt the queue will retry, not only the final failure.
    assert.deepEqual(noted, ['1: transient GitHub failure'])
  })

  it('starts a retried run with a fresh attempt budget, not the dead run’s count', async () => {
    // Four distinct candidates: a repeated diff is refused without a sandbox run.
    const client = new ScriptedDeepModel(['a', 'b', 'c', 'd'].map((p) => finalRepair(`patch ${p}`)))
    const checkpointer = new MemorySaver()
    const recorder = createMemoryRecorder()
    const verdicts: SandboxOutcome['verdict'][] = ['fail', 'fail', 'fail', 'pass']
    const scriptedSandbox: SandboxProvider = {
      runValidation: async () => ({
        verdict: verdicts.shift() ?? 'pass',
        commands: ['pnpm test'],
        output: 'not yet',
      }),
    }
    const finished: FinishedStatus[] = []
    const retryDeps = deps({
      markFinished: async (_runId, status) => {
        finished.push(status)
      },
      createTools: () => ({ git, sandbox: scriptedSandbox, recorder }),
      repairOptions: { chatModel: client, model: 'gpt-6' },
      checkpointer,
    })

    // Two failing candidates: the graph gives up with attempt 2 in the checkpoint.
    await graphStep({ runId: 'run-1' }, { logger: { info: () => {} } }, retryDeps)
    // The same thread again, as a retry would be. One failure, then a pass. Had the
    // checkpoint's count carried over, attempt 3 would have failed and given up.
    await graphStep({ runId: 'run-1' }, { logger: { info: () => {} } }, retryDeps)

    assert.deepEqual(finished, ['failed', 'succeeded'])
    assert.deepEqual(
      recorder.sandboxes.map((row) => row.attemptNumber),
      [1, 2, 1, 2],
    )
  })

  it('does not let a duplicate first attempt reclaim a running run', async () => {
    const { calls, client } = recordingClient()
    const retryFlags: boolean[] = []

    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 } },
      deps({
        markRunning: async (_runId, retry) => {
          retryFlags.push(retry)
          return false
        },
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )

    assert.deepEqual(retryFlags, [false])
    assert.equal(calls.length, 0)
  })

  it('disposes the run workspace whether the graph merges or throws', async () => {
    const { client } = recordingClient()
    const disposed: string[] = []

    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        createTools: () => ({
          git,
          sandbox,
          recorder: createMemoryRecorder(),
          dispose: async () => void disposed.push('merged'),
        }),
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )

    await assert.rejects(() =>
      graphStep(
        { runId: 'run-1' },
        { logger: { info: () => {} } },
        deps({
          createTools: () => ({
            git: { ...git, fetch: async () => Promise.reject(new Error('403 from GitHub')) },
            sandbox,
            recorder: createMemoryRecorder(),
            dispose: async () => void disposed.push('threw'),
          }),
          repairOptions: { chatModel: client, model: 'gpt-6' },
        }),
      ),
    )

    assert.deepEqual(disposed, ['merged', 'threw'])
  })

  it('fails a heal with no usable providers without retrying and disposes its workspace', async () => {
    const disposed: string[] = []
    const finished: [FinishedStatus, string | undefined][] = []
    const attempts: number[] = []
    const recorder = createMemoryRecorder()
    await graphStep(
      { runId: 'run-1', modelSettings: { provider: 'codex' } },
      { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 } },
      deps({
        providerEnv: async () => ({ CODEX_HOME: path.join(repoRoot, 'tests', 'fixtures') }),
        repairOptions: { find: () => null },
        createTools: () => ({
          git,
          sandbox,
          recorder,
          dispose: async () => void disposed.push('configuration failed'),
        }),
        markFinished: async (_runId, status, reason) => void finished.push([status, reason]),
        recordAttemptFailure: async (_runId, attempt) => void attempts.push(attempt),
      }),
    )

    assert.deepEqual(disposed, ['configuration failed'])
    assert.deepEqual(attempts, [])
    assert.equal(finished.length, 1)
    assert.equal(finished[0]?.[0], 'failed')
    assert.match(finished[0]?.[1] ?? '', /Configure a provider on the worker/)
    assert.deepEqual(
      recorder.audits
        .filter((audit) => audit.eventType === 'run.provider_unavailable')
        .map((audit) => audit.payload.provider),
      ['codex', 'claude', 'cursor'],
    )
  })

  it('queues a limited heal again for the reset, spending none of its attempts', async () => {
    const limits = createMemoryLimitStore()
    const resetsAt = new Date(Date.now() + 3_600_000)
    await limits.record('codex', resetsAt, 'Codex reached its usage limit.')
    const deferred: { provider: string | null; resumeAt: Date }[] = []
    const added: { identifier: string; payload: unknown; runAt: Date; jobKey: string }[] = []
    const finished: string[] = []

    await graphStep(
      { runId: 'run-1', modelSettings: { provider: 'codex', onLimit: 'wait' } },
      {
        logger: { info: () => {} },
        job: { attempts: 1, max_attempts: 3 },
        addJob: async (identifier, payload, spec) => {
          added.push({ identifier, payload, runAt: spec.runAt, jobKey: spec.jobKey })
        },
      },
      deps({
        limits,
        repairOptions: { find: () => null },
        deferRun: async (_runId, deferral) => {
          deferred.push(deferral)
          return true
        },
        markFinished: async (_runId, status) => void finished.push(status),
      }),
    )

    assert.deepEqual(finished, [])
    assert.equal(deferred[0]?.provider, 'codex')
    assert.equal(deferred[0]?.resumeAt.toISOString(), resetsAt.toISOString())
    assert.equal(added[0]?.identifier, 'graph_step')
    assert.equal(added[0]?.jobKey, 'run-1')
    assert.equal(added[0]?.runAt.toISOString(), resetsAt.toISOString())
    assert.deepEqual(added[0]?.payload, {
      runId: 'run-1',
      modelSettings: { provider: 'codex', onLimit: 'wait' },
      deferrals: 1,
    })
  })

  it('queues a heal again when the sandbox could not run, spending none of its attempts', async () => {
    const { client } = recordingClient()
    const deferred: { provider: string | null; resumeAt: Date }[] = []
    const added: { identifier: string; runAt: Date }[] = []
    const finished: string[] = []
    const down = {
      runValidation: async () => ({
        verdict: 'error' as const,
        commands: ['test'],
        output: 'failed to connect to the docker API',
      }),
    }

    await graphStep(
      { runId: 'run-1' },
      {
        logger: { info: () => {} },
        job: { attempts: 1, max_attempts: 3 },
        addJob: async (identifier, _payload, spec) => {
          added.push({ identifier, runAt: spec.runAt })
        },
      },
      deps({
        repairOptions: { chatModel: client, model: 'gpt-6' },
        createTools: () => ({ git, sandbox: down, recorder: createMemoryRecorder() }),
        deferRun: async (_runId, deferral) => {
          deferred.push(deferral)
          return true
        },
        markFinished: async (_runId, status) => void finished.push(status),
      }),
    )

    assert.deepEqual(finished, [])
    assert.equal(deferred[0]?.provider, null)
    assert.equal(added[0]?.identifier, 'graph_step')
    // A dead daemon is resumed in seconds. A missing image still waits out the long delay.
    const resumeAt = added[0]?.runAt.getTime() ?? 0
    assert.ok(resumeAt > Date.now())
    assert.ok(resumeAt < Date.now() + 20_000)
  })

  it('fails a heal that has waited for provider limits too often, without a queue retry', async () => {
    const limits = createMemoryLimitStore()
    await limits.record('codex', new Date(Date.now() + 3_600_000), 'limited')
    const finished: [string, string | undefined][] = []

    // Resolves: a rethrow would have the queue run the heal again into the same limit.
    await graphStep(
      {
        runId: 'run-1',
        modelSettings: { provider: 'codex', onLimit: 'wait' },
        deferrals: MAX_HEAL_DEFERRALS,
      },
      { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 }, addJob: async () => {} },
      deps({
        limits,
        repairOptions: { find: () => null },
        deferRun: async () => true,
        markFinished: async (_runId, status, reason) => void finished.push([status, reason]),
      }),
    )
    assert.equal(finished[0]?.[0], 'failed')
    assert.match(finished[0]?.[1] ?? '', /Codex is limited until/)
  })

  it('fails a heal whose sandbox stayed down through every wait, without a queue retry', async () => {
    const finished: [string, string | undefined][] = []
    const attemptFailures: number[] = []

    await graphStep(
      { runId: 'run-1', deferrals: MAX_HEAL_DEFERRALS },
      { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 }, addJob: async () => {} },
      deps({
        createTools: () => ({
          git,
          sandbox: { ...sandbox, unavailable: async () => 'Docker is not running.' },
          recorder: createMemoryRecorder(),
        }),
        deferRun: async () => true,
        recordAttemptFailure: async (_runId, attempt) => void attemptFailures.push(attempt),
        markFinished: async (_runId, status, reason) => void finished.push([status, reason]),
      }),
    )

    assert.deepEqual(finished, [['failed', 'Docker is not running.']])
    assert.deepEqual(attemptFailures, [])
  })

  it('waits for a sandbox that cannot run before paying for any repair', async () => {
    const { client, calls } = recordingClient()
    const added: unknown[] = []
    const deferred: { provider: string | null; resumeAt: Date }[] = []

    await graphStep(
      { runId: 'run-1' },
      {
        logger: { info: () => {} },
        job: { attempts: 1, max_attempts: 3 },
        addJob: async (_identifier, payload) => void added.push(payload),
      },
      deps({
        repairOptions: { chatModel: client, model: 'gpt-6' },
        createTools: () => ({
          git,
          sandbox: {
            ...sandbox,
            unavailable: async () =>
              "Docker could not pull python:3.14-slim: docker-credential-desktop is not on the worker's PATH.",
          },
          recorder: createMemoryRecorder(),
        }),
        deferRun: async (_runId, deferral) => {
          deferred.push(deferral)
          return true
        },
      }),
    )

    assert.equal(calls.length, 0)
    assert.equal(deferred[0]?.provider, null)
    assert.ok((deferred[0]?.resumeAt.getTime() ?? 0) > Date.now() + 60_000)
    assert.deepEqual(added, [{ runId: 'run-1', deferrals: 1 }])
  })

  it('carries an untested candidate into the deferred job and tests it on resume without a repair', async () => {
    const first = recordingClient()
    const added: Record<string, unknown>[] = []
    const down = {
      runValidation: async () => ({
        verdict: 'error' as const,
        commands: ['test'],
        output: 'docker could not get the sandbox image',
      }),
    }

    await graphStep(
      { runId: 'run-1' },
      {
        logger: { info: () => {} },
        job: { attempts: 1, max_attempts: 3 },
        addJob: async (_identifier, payload) => void added.push(payload as Record<string, unknown>),
      },
      deps({
        repairOptions: { chatModel: first.client, model: 'gpt-6' },
        createTools: () => ({ git, sandbox: down, recorder: createMemoryRecorder() }),
        deferRun: async () => true,
      }),
    )

    const untested = added[0]?.untested as { attemptNumber: number; patch: string } | undefined
    assert.equal(untested?.attemptNumber, 1)
    assert.match(untested?.patch ?? '', /test patch/)

    // The sandbox is back: the resumed heal tests that same diff and asks no model for another.
    const second = recordingClient()
    const tested: number[] = []
    const recorder = createMemoryRecorder()
    const finished: string[] = []
    await graphStep(
      added[0],
      { logger: { info: () => {} }, job: { attempts: 1, max_attempts: 3 } },
      deps({
        repairOptions: { chatModel: second.client, model: 'gpt-6' },
        createTools: () => ({
          git,
          sandbox: {
            runValidation: async (input: { attemptNumber: number }) => {
              tested.push(input.attemptNumber)
              return { verdict: 'pass' as const, commands: ['test'], output: '' }
            },
          },
          recorder,
        }),
        markFinished: async (_runId, status) => void finished.push(status),
      }),
    )

    assert.equal(second.calls.length, 0)
    assert.deepEqual(tested, [1])
    assert.ok(recorder.audits.some((row) => row.eventType === 'run.candidate_resumed'))
    assert.deepEqual(finished, ['succeeded'])
  })

  it('marks the run failed when the run tools cannot be built on the last attempt', async () => {
    const finished: (string | undefined)[][] = []

    await assert.rejects(
      () =>
        graphStep(
          { runId: 'run-1' },
          { logger: { info: () => {} }, job: { attempts: 3, max_attempts: 3 } },
          deps({
            createTools: () => {
              throw new Error('workspace root is not writable')
            },
            markFinished: async (_runId, status, reason) => void finished.push([status, reason]),
          }),
        ),
      /workspace root is not writable/,
    )

    // The reason is what `adamant run` shows; the stack stays in the worker log.
    assert.deepEqual(finished, [['failed', 'workspace root is not writable']])
  })

  it('records why a run failed without the addresses its error named', async () => {
    const finished: (string | undefined)[][] = []

    await assert.rejects(
      () =>
        graphStep(
          { runId: 'run-1' },
          { logger: { info: () => {} }, job: { attempts: 3, max_attempts: 3 } },
          deps({
            createTools: () => {
              throw new Error(
                'Clone failed: https://x-access-token@github.com/acme/demo.git into /var/adamant/run-1/src',
              )
            },
            markFinished: async (_runId, status, reason) => void finished.push([status, reason]),
          }),
        ),
      // The queue still gets the error as it was, for the worker log.
      /x-access-token@github\.com/,
    )

    assert.deepEqual(finished, [['failed', 'Clone failed: a service into a path']])
  })

  it('builds the run tools from the loaded run, not from the payload', async () => {
    const { client } = recordingClient()
    const seen: HealRun[] = []

    await graphStep(
      { runId: 'run-1' },
      { logger: { info: () => {} } },
      deps({
        createTools: (healRun) => {
          seen.push(healRun)
          return { git, sandbox, recorder: createMemoryRecorder() }
        },
        repairOptions: { chatModel: client, model: 'gpt-6' },
      }),
    )

    assert.equal(seen[0]?.runId, 'run-1')
    assert.equal(seen[0]?.owner, 'acme')
    assert.equal(seen[0]?.defaultBranch, 'main')
  })

  it('rejects a payload without runId', async () => {
    await assert.rejects(
      () => graphStep({}, { logger: { info: () => {} } }, deps()),
      /graph_step payload must be an object with runId/,
    )
  })

  it('drains expired OAuth states until a partial batch', async () => {
    const batches = [1_000, 1_000, 17]
    const deleted = await drainExpiredOAuthStates(async () => batches.shift() ?? 0)

    assert.equal(deleted, 2_017)
    assert.equal(batches.length, 0)
  })

  it('caps OAuth state cleanup at fifty full batches', async () => {
    let calls = 0
    const deleted = await drainExpiredOAuthStates(async () => {
      calls += 1
      return 1_000
    })

    assert.equal(calls, 50)
    assert.equal(deleted, 50_000)
  })

  it('runs more than one heal at a time unless told otherwise', () => {
    assert.equal(readConcurrency({}), 2)
    assert.equal(readConcurrency({ ADAMANT_WORKER_CONCURRENCY: '6' }), 6)
    for (const bad of ['0', '-1', '1.5', 'many']) {
      assert.equal(readConcurrency({ ADAMANT_WORKER_CONCURRENCY: bad }), 2, bad)
    }
  })

  it('uses a direct database session for Graphile Worker notifications', () => {
    const pooled = 'postgres://worker@ep-test-pooler.example.test/adamant'
    const direct = 'postgres://worker@ep-test.example.test/adamant'
    const explicit = 'postgres://worker@db.example.test/adamant'
    const local = 'postgres://worker@localhost/adamant'
    assert.equal(readWorkerDatabaseUrl({ NEON_DATABASE_URL: pooled }), direct)
    assert.equal(
      readWorkerDatabaseUrl({ NEON_DATABASE_URL: pooled, NEON_DATABASE_URL_UNPOOLED: explicit }),
      explicit,
    )
    assert.equal(readWorkerDatabaseUrl({ DATABASE_URL: local }), local)
    assert.equal(readWorkerDatabaseUrl({}), undefined)
  })

  it('puts worktrees where the sandbox host can mount them when configured', () => {
    assert.equal(
      readWorkspaceRoot({ ADAMANT_WORKSPACE_ROOT: '/var/lib/adamant' }),
      '/var/lib/adamant',
    )
    assert.match(readWorkspaceRoot({}), /adamant-workspaces$/)
  })

  it('keeps package caches under the workspace root unless told otherwise', () => {
    assert.equal(
      readSandboxCacheRoot('/var/lib/adamant', {}),
      path.join('/var/lib/adamant', '.cache'),
    )
    assert.equal(
      readSandboxCacheRoot('/var/lib/adamant', { ADAMANT_SANDBOX_CACHE_ROOT: '/mnt/cache' }),
      '/mnt/cache',
    )
    assert.equal(
      readSandboxCacheRoot('/var/lib/adamant', { ADAMANT_SANDBOX_CACHE_ROOT: 'none' }),
      null,
    )
  })

  it('evicts idle caches after two weeks unless told otherwise', () => {
    const day = 24 * 60 * 60_000
    assert.equal(readSandboxCacheMaxAgeMs({}), 14 * day)
    assert.equal(readSandboxCacheMaxAgeMs({ ADAMANT_SANDBOX_CACHE_MAX_AGE_DAYS: '3' }), 3 * day)
    assert.equal(readSandboxCacheMaxAgeMs({ ADAMANT_SANDBOX_CACHE_MAX_AGE_DAYS: 'soon' }), 14 * day)
  })

  it('refuses to start without DATABASE_URL', async () => {
    const env: NodeJS.ProcessEnv = {}
    if (process.env.PATH) env.PATH = process.env.PATH
    if (process.env.HOME) env.HOME = process.env.HOME

    const proc = spawn(process.execPath, ['--experimental-strip-types', 'server/worker/index.ts'], {
      cwd: repoRoot,
      env,
    })
    let stderr = ''
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    const code = await new Promise<number | null>((resolve) => proc.on('close', resolve))
    assert.equal(code, 1)
    assert.match(stderr, /DATABASE_URL is required to start @adamant\/worker/)
  })
})
