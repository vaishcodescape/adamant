import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type GitProvider, type SandboxProvider } from '../../server/agent/deps.ts'
import { compileHealGraph } from '../../server/agent/graph.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { SecureGitClient, ToolDeniedError } from '../../server/agent/tools.ts'
import { createTestFaultInjector } from '../../server/shared/fault-injection.ts'
import { initialState, MAX_HEAL_DEFERRALS } from '../../server/worker/index.ts'

const REPO = { owner: 'octo', name: 'repo', installationId: '1', defaultBranch: 'main' }
const SHA_A = 'a'.repeat(40)
const VALID_PATCH = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,3 @@',
  ' export function ok() {',
  '-  return false',
  '+  return true',
  ' }',
].join('\n')

function baseGit(onPush?: () => void, onOpenPr?: () => void): GitProvider {
  return {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async () => {},
    commit: async () => {},
    push: async () => {
      onPush?.()
      return 'b'.repeat(40)
    },
    openPr: async () => {
      onOpenPr?.()
      return { number: 7, url: 'https://github.com/octo/repo/pull/7' }
    },
    mergePr: async () => {},
    getFailureLogs: async () => 'AssertionError: expected true\n at src/app.ts:2:3',
    conflictStillActive: async () => false,
    readFile: async () => ({ path: 'src/app.ts', text: 'export function ok(){return false}' }),
    resetToBase: async () => {},
    listFiles: async () => ['src/app.ts'],
    search: async () => '',
  }
}

describe('E7 US-04 — Validation Interruption', () => {
  it('blocks publication when validation is interrupted before recording a passing verdict', async () => {
    const injector = createTestFaultInjector([
      {
        checkpoint: 'validation.sandbox.after',
        runId: 'run-val-interrupt',
        attempt: 1,
        trigger: { kind: 'once' },
        action: {
          kind: 'throw',
          error: () => new Error('Worker lost connection right after container exited'),
        },
      },
    ])

    const recorder = createMemoryRecorder()
    let pushCalled = 0
    let prCalled = 0
    const git = baseGit(
      () => {
        pushCalled += 1
      },
      () => {
        prCalled += 1
      },
    )
    const sandbox: SandboxProvider = {
      runValidation: async () => ({
        verdict: 'pass',
        commands: ['node --test'],
        exitCode: 0,
        output: 'ok',
      }),
    }

    const graph = compileHealGraph({
      git,
      sandbox,
      recorder,
      faultInjector: injector,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    })

    await assert.rejects(
      () =>
        graph.invoke({
          runId: 'run-val-interrupt',
          repository: REPO,
          baseSha: SHA_A,
          kind: 'ci',
          attemptNumber: 0,
          maxAttempts: 2,
        }),
      /Worker lost connection right after container exited/,
    )

    assert.equal(pushCalled, 0)
    assert.equal(prCalled, 0)
    assert.equal(recorder.sandboxes.length, 0)
    assert.equal(await recorder.latestSandboxVerdict(), null)

    // SecureGitClient strictly refuses publication when no persisted sandbox verdict exists
    const gateway = new SecureGitClient(git, 'run-val-interrupt', recorder)
    await assert.rejects(() => gateway.push('adamant/run-val-interrupt'), ToolDeniedError)
  })

  it('does not treat partial/timed-out sandbox results as passing and recovers deterministically when retried', async () => {
    const injector = createTestFaultInjector([
      {
        checkpoint: 'validation.sandbox.before',
        runId: 'run-val-retry',
        attempt: 1,
        trigger: { kind: 'once' },
        action: { kind: 'delay', delayMs: 1 },
      },
    ])

    const recorder = createMemoryRecorder()
    let calls = 0
    let pushCalled = 0
    const sandbox: SandboxProvider = {
      runValidation: async () => {
        calls += 1
        if (calls === 1) {
          return {
            verdict: 'timeout',
            commands: ['node --test'],
            output: 'partial suite output: 1 passed, remaining tests timed out',
          }
        }
        return {
          verdict: 'pass',
          commands: ['node --test'],
          exitCode: 0,
          output: 'all tests passed',
        }
      },
    }

    const graph = compileHealGraph({
      git: baseGit(() => {
        pushCalled += 1
      }),
      sandbox,
      recorder,
      faultInjector: injector,
      repair: {
        repair: async ({ previousAttempt }) => ({
          diagnosis: 'd',
          plan: 'p',
          patch: previousAttempt
            ? VALID_PATCH.replace('+  return true', '+  return Boolean(true)')
            : VALID_PATCH,
        }),
      },
    })

    const out = await graph.invoke({
      runId: 'run-val-retry',
      repository: REPO,
      baseSha: SHA_A,
      kind: 'ci',
      attemptNumber: 0,
      maxAttempts: 2,
    })

    assert.equal(out.status, 'completed')
    assert.equal(calls, 2)
    assert.equal(pushCalled, 1)
    assert.equal(recorder.sandboxes[0]?.verdict, 'timeout')
    assert.equal(recorder.sandboxes[1]?.verdict, 'pass')
    assert.equal(recorder.patches[0]?.outcome, 'failed_validation')
    assert.equal(recorder.patches[1]?.outcome, 'success')
  })

  it('converts sandbox infrastructure errors into SandboxUnavailableError and preserves untestedCandidate cleanly', async () => {
    const recorder = createMemoryRecorder()
    let invocations = 0
    let dockerDown = false
    const injector = createTestFaultInjector([
      {
        checkpoint: 'validation.sandbox.before',
        runId: 'run-val-docker-down',
        attempt: 1,
        trigger: { kind: 'once' },
        action: {
          kind: 'effect',
          effect: () => {
            dockerDown = true
          },
        },
      },
    ])
    const sandbox: SandboxProvider = {
      unavailable: async () => (dockerDown ? 'Cannot connect to the Docker daemon' : null),
      runValidation: async () => {
        invocations += 1
        return {
          verdict: 'error',
          commands: ['docker run'],
          output: 'Cannot connect to the Docker daemon',
        }
      },
    }

    const graph = compileHealGraph({
      git: baseGit(),
      sandbox,
      recorder,
      faultInjector: injector,
      repair: {
        repair: async () => ({ diagnosis: 'd', plan: 'p', patch: VALID_PATCH }),
      },
    })

    await assert.rejects(
      () =>
        graph.invoke(
          initialState({
            runId: 'run-val-docker-down',
            baseSha: SHA_A,
            repositoryId: 'repo-1',
            owner: 'octo',
            name: 'repo',
            defaultBranch: 'main',
            installationId: '1',
            kind: 'ci',
          }),
        ),
      (err: unknown) => {
        assert.equal((err as Error).name, 'SandboxUnavailableError')
        const candidate = (err as { candidate?: { attemptNumber: number; patch: string } })
          .candidate
        assert.equal(candidate?.attemptNumber, 1)
        assert.equal(candidate?.patch, `${VALID_PATCH}\n`)
        return true
      },
    )

    // initialState with untestedCandidate resumes same attemptNumber (1) without spending extra attempt
    const resumed = initialState(
      {
        runId: 'run-val-docker-down',
        baseSha: SHA_A,
        repositoryId: 'repo-1',
        owner: 'octo',
        name: 'repo',
        defaultBranch: 'main',
        installationId: '1',
        kind: 'ci',
      },
      { attemptNumber: 1, patch: VALID_PATCH, diagnosis: 'd', plan: 'p' },
    )
    assert.equal(resumed.attemptNumber, 0)
    assert.equal(resumed.untestedCandidate?.patch, VALID_PATCH)
    assert.equal(MAX_HEAL_DEFERRALS, 6)
    assert.equal(invocations, 1)
  })
})
