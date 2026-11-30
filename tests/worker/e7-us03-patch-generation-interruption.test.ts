import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileHealGraph } from '../../server/agent/graph.ts'
import {
  LlmTruncatedError,
  type GitProvider,
  type SandboxProvider,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { graphStep } from '../../server/worker/index.ts'
import { type WorkerLeaseContext } from '../../server/worker/runs.ts'

const REPO = { owner: 'octo', name: 'repo', installationId: '1', defaultBranch: 'main' }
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

const ALT_VALID_PATCH = [
  'diff --git a/src/math.ts b/src/math.ts',
  '--- a/src/math.ts',
  '+++ b/src/math.ts',
  '@@ -1,3 +1,3 @@',
  ' export function add(a: number, b: number) {',
  '-  return a - b',
  '+  return Number(a) + Number(b)',
  ' }',
].join('\n')

function baseGit(): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => 'deadbeef'.repeat(5),
    openPr: async () => ({ number: 12, url: 'https://github.com/octo/repo/pull/12' }),
    mergePr: async () => {},
    getFailureLogs: async () =>
      'not ok 1 - add works\n  AssertionError: 1 !== 3\n    at src/math.ts:2:3',
    conflictStillActive: async () => false,
    readFile: async () => ({ path: 'src/math.ts', text: 'export function add(a,b){return a-b}' }),
    resetToBase: async () => {},
    listFiles: async () => ['src/math.ts'],
    search: async () => '',
  }
}

function baseSandbox(verdict: 'pass' | 'fail' = 'pass'): SandboxProvider {
  return {
    runValidation: async () => ({
      verdict,
      commands: ['node --test'],
      exitCode: verdict === 'pass' ? 0 : 1,
      output: verdict === 'pass' ? 'ok' : 'test failed',
    }),
  }
}

describe('E7 US-03 — Patch Generation Interruption', () => {
  it('bounds repair attempts cleanly when LlmTruncatedError / interrupted generation hits patchNode', async () => {
    const injector = createTestFaultInjector([
      {
        checkpoint: 'repair.generate.before',
        runId: 'run-gen-trunc',
        attempt: 1,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new LlmTruncatedError('token budget exhausted mid-diff'),
        },
      },
      {
        checkpoint: 'repair.generate.after',
        runId: 'run-gen-trunc',
        attempt: 2,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new LlmTruncatedError('output truncated again'),
        },
      },
    ])

    const recorder = createMemoryRecorder()
    let applyCount = 0
    let sandboxCount = 0
    let pushCount = 0

    const git: GitProvider = {
      ...baseGit(),
      applyPatch: async () => {
        applyCount += 1
      },
      push: async () => {
        pushCount += 1
        return 'b'.repeat(40)
      },
    }
    const sandbox: SandboxProvider = {
      runValidation: async () => {
        sandboxCount += 1
        return { verdict: 'pass', commands: ['node --test'], exitCode: 0, output: 'ok' }
      },
    }

    const graph = compileHealGraph({
      git,
      sandbox,
      recorder,
      faultInjector: injector,
      repair: {
        repair: async () => ({
          diagnosis: 'off by sign',
          plan: 'change - to +',
          patch: VALID_PATCH,
        }),
      },
    })

    const out = await graph.invoke({
      runId: 'run-gen-trunc',
      repository: REPO,
      baseSha: 'a'.repeat(40),
      kind: 'ci',
      attemptNumber: 0,
      maxAttempts: 2,
    })

    assert.equal(out.status, 'failed')
    assert.match(out.error ?? '', /stopped after 2 attempt/)
    assert.equal(applyCount, 0)
    assert.equal(sandboxCount, 0)
    assert.equal(pushCount, 0)
    assert.equal(recorder.patches.length, 2)
    assert.ok(recorder.patches.every((p) => p.outcome === 'generation_error'))
    assert.equal(recorder.sandboxes.length, 0)
    assert.equal(injector.summary().fired, 2)
  })

  it('releases lease to queued on unexpected crash after candidate synthesis without validating stale partial diff', async () => {
    const runId = '00000000-0000-4000-8000-000000000303'
    let status = 'queued'
    let recoveryReason = ''
    let terminalCalls = 0
    let applyCount = 0
    let sandboxCount = 0
    let pushCount = 0
    const recorder = createMemoryRecorder()

    const injector = createTestFaultInjector([
      {
        checkpoint: 'repair.generate.after',
        runId,
        attempt: 1,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => {
            const err = new Error('Connection terminated unexpectedly after synthesis') as Error & {
              code?: string
            }
            err.code = 'ECONNRESET'
            return err
          },
        },
      },
    ])

    const lease: WorkerLeaseContext = {
      runId,
      workerId: 'w-gen-1',
      leaseToken: '00000000-0000-4000-8000-000000000399',
      leaseGeneration: 1,
      leasedUntil: new Date(Date.now() + 60_000),
    }

    const commonDeps = {
      workerId: 'w-gen-1',
      faultInjector: injector,
      loadRun: async () => ({
        runId,
        baseSha: 'a'.repeat(40),
        repositoryId: '00000000-0000-4000-8000-000000000101',
        owner: 'octo',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'ci' as const,
        execution: 'worker' as const,
      }),
      markRunning: async () => true,
      acquireLease: async () => {
        status = 'running'
        return lease
      },
      releaseLease: async (_ctx: WorkerLeaseContext, opts?: { nextStatus?: 'queued' }) => {
        if (opts?.nextStatus === 'queued') {
          status = 'queued'
          return true
        }
        return false
      },
      recordAttemptFailure: async (_id: string, _attempt: number, reason: string) => {
        recoveryReason = reason
      },
      markFinished: async (
        _id: string,
        next: 'succeeded' | 'failed' | 'awaiting_hitl',
        _reason?: string,
      ) => {
        terminalCalls += 1
        status = next
      },
      createTools: () => ({
        git: {
          ...baseGit(),
          applyPatch: async () => {
            applyCount += 1
          },
          push: async () => {
            pushCount += 1
            return 'c'.repeat(40)
          },
        },
        sandbox: baseSandbox('pass'),
        recorder,
      }),
      repairOptions: {
        find: () => null,
      },
    }

    // Intercept repair call deterministically without needing live API model
    const graphWithInjectedCrash = compileHealGraph({
      git: {
        ...baseGit(),
        applyPatch: async () => {
          applyCount += 1
        },
        push: async () => {
          pushCount += 1
          return 'c'.repeat(40)
        },
      },
      sandbox: {
        runValidation: async () => {
          sandboxCount += 1
          return { verdict: 'pass', commands: ['node --test'], exitCode: 0, output: 'ok' }
        },
      },
      recorder,
      faultInjector: injector,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    })

    // Inside patchNode, unexpected non-ToolDeniedError rethrows and aborts worker pass cleanly
    await assert.rejects(
      () =>
        graphWithInjectedCrash.invoke({
          runId,
          repository: REPO,
          baseSha: 'a'.repeat(40),
          kind: 'ci',
          attemptNumber: 0,
          maxAttempts: 2,
        }),
      /Connection terminated unexpectedly/,
    )
    assert.equal(applyCount, 0)
    assert.equal(sandboxCount, 0)
    assert.equal(pushCount, 0)

    // Interruption during repair.patch.apply records generation_error and never enters sandbox
    const applyFaultInjector = createTestFaultInjector([
      {
        checkpoint: 'repair.patch.apply',
        runId: 'run-apply-fault',
        attempt: 1,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new Error('worktree IO interrupted during git apply'),
        },
      },
    ])
    const applyRecorder = createMemoryRecorder()
    let applyRetrySandboxRuns = 0
    const retryGraph = compileHealGraph({
      git: baseGit(),
      sandbox: {
        runValidation: async () => {
          applyRetrySandboxRuns += 1
          return { verdict: 'pass', commands: ['node --test'], exitCode: 0, output: 'ok' }
        },
      },
      recorder: applyRecorder,
      faultInjector: applyFaultInjector,
      repair: {
        repair: async ({ previousAttempt }) => ({
          diagnosis: 'd',
          plan: 'p',
          // Vary diff genuinely on attempt 2 (normalizePatch trims trailing newlines)
          patch: previousAttempt ? ALT_VALID_PATCH : VALID_PATCH,
        }),
      },
    })
    const recovered = await retryGraph.invoke({
      runId: 'run-apply-fault',
      repository: REPO,
      baseSha: 'a'.repeat(40),
      kind: 'ci',
      attemptNumber: 0,
      maxAttempts: 2,
    })
    assert.equal(recovered.status, 'completed')
    assert.equal(applyRetrySandboxRuns, 1)
    assert.equal(applyRecorder.patches[0]?.outcome, 'generation_error')
    assert.equal(applyRecorder.patches[1]?.outcome, 'success')

    // Verify graphStep transient fault release behavior directly with ECONNRESET on acquire/lease
    const graphStepInjector = createTestFaultInjector([
      {
        checkpoint: 'worker.lease.acquired',
        runId,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => {
            const err = new Error('transient socket drop') as Error & { code?: string }
            err.code = 'ECONNRESET'
            return err
          },
        },
      },
    ])

    await assert.rejects(
      () =>
        graphStep(
          { runId },
          { logger: { info: () => {}, warn: () => {} }, job: { attempts: 1, max_attempts: 3 } },
          { ...commonDeps, faultInjector: graphStepInjector },
        ),
      /transient socket drop/,
    )
    assert.equal(status, 'queued')
    assert.equal(terminalCalls, 0)
    assert.match(recoveryReason, /could not be reached/i)
  })
})
