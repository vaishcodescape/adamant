import { describe, it } from 'node:test'
import * as assert from 'node:assert'
import { compileHealGraph } from '../../server/agent/graph.ts'
import {
  type AgentDependencies,
  type GitProvider,
  type SandboxProvider,
  type LlmProvider,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder, type MemoryRecorder } from '../../server/agent/recorder.ts'
import { SandboxUnavailableError } from '../../server/agent/sandbox-unavailable.ts'
import { SecureGitClient } from '../../server/agent/tools.ts'
import { type AgentState } from '../../server/agent/state.ts'

const HEAD_SHA = 'ab12'.repeat(10)

const repository = {
  owner: 'test',
  name: 'repo',
  installationId: 'inst-1',
  defaultBranch: 'main',
}

const mockGit = (overrides: Partial<GitProvider> = {}): GitProvider => ({
  fetch: async () => {},
  checkout: async () => {},
  applyPatch: async () => {},
  commit: async () => {},
  push: async () => HEAD_SHA,
  openPr: async () => ({ number: 123, url: 'https://github.com/test/repo/pull/123' }),
  mergePr: async () => {},
  getFailureLogs: async () => 'Error: boom at src/app.ts:10',
  readFile: async () => null,
  resetToBase: async () => {},
  listFiles: async () => [],
  search: async () => '',
  conflictStillActive: async () => {
    throw new Error('conflictStillActive is not supported for this test double')
  },
  ...overrides,
})

describe('Agent System LangGraph Core', () => {
  const createMockDeps = (): AgentDependencies & {
    recorder: MemoryRecorder
    llm: LlmProvider
  } => ({
    git: mockGit(),
    sandbox: {
      runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
    } as SandboxProvider,
    llm: {
      diagnose: async () => 'diagnostics-result',
      plan: async () => 'plan-result',
      patch: async () => 'patch-result',
    } as unknown as LlmProvider,
    recorder: createMemoryRecorder(),
  })

  it('graph can be constructed', () => {
    const graph = compileHealGraph(createMockDeps())
    assert.ok(graph)
  })

  it('successful sandbox routes to openPr, mergePr, and ends in completed', async () => {
    const deps = createMockDeps()
    const graph = compileHealGraph(deps)

    const finalState = await graph.invoke({ runId: 'run-1', repository, baseSha: 'abc' })

    assert.strictEqual(finalState.status, 'completed')
    assert.strictEqual(finalState.sandboxResult?.verdict, 'pass')
    assert.strictEqual(finalState.prNumber, 123)
    assert.strictEqual(finalState.prUrl, 'https://github.com/test/repo/pull/123')
    assert.deepStrictEqual(
      deps.recorder.sandboxes.map((row) => row.verdict),
      ['pass'],
    )
    assert.strictEqual(deps.recorder.publications.length, 1)
  })

  it('failed sandbox routes back to diagnose and increments attempt number', async () => {
    const deps = createMockDeps()
    let sandboxCalls = 0
    deps.sandbox.runValidation = async () => {
      sandboxCalls++
      return { verdict: 'fail', commands: [], output: 'still red' }
    }
    // A repeat of the rejected diff is not validated again, so each try differs.
    let patchCalls = 0
    deps.llm.patch = async () => `patch-${++patchCalls}`

    const graph = compileHealGraph(deps)
    const finalState = await graph.invoke({
      runId: 'run-2',
      repository,
      baseSha: 'abc',
      maxAttempts: 2,
    })

    assert.strictEqual(sandboxCalls, 2)
    assert.strictEqual(finalState.attemptNumber, 2)
  })

  it('enforces a maximum of exactly two repair candidates by default', async () => {
    const deps = createMockDeps()
    let patchCalls = 0
    deps.llm.patch = async () => {
      patchCalls++
      return `patch-${patchCalls}`
    }
    deps.sandbox.runValidation = async () => ({
      verdict: 'fail',
      commands: [],
      output: 'still red',
    })

    const graph = compileHealGraph(deps)
    const finalState = await graph.invoke({
      runId: 'run-3',
      repository,
      baseSha: 'abc',
    }) // using default maxAttempts

    assert.strictEqual(patchCalls, 2)
    assert.strictEqual(finalState.attemptNumber, 2)
    assert.strictEqual(finalState.status, 'failed')
    assert.match(String(finalState.error), /without a passing sandbox/)
    assert.strictEqual(deps.recorder.publications.length, 0)
  })

  it('parses the failure once and reuses it across attempts', async () => {
    const deps = createMockDeps()
    let logCalls = 0
    deps.git.getFailureLogs = async () => {
      logCalls++
      return 'FAIL test/app.test.ts\nError: boom at src/app.ts:10'
    }
    deps.sandbox.runValidation = async () => ({ verdict: 'fail', commands: [], output: 'red' })

    const graph = compileHealGraph(deps)
    const finalState = await graph.invoke({ runId: 'run-4', repository, baseSha: 'abc' })

    assert.strictEqual(logCalls, 1)
    assert.strictEqual(finalState.failure?.location, 'src/app.ts:10')
  })

  it('ends before any model call when no job failed at the commit', async () => {
    const deps = createMockDeps()
    deps.git.getFailureLogs = async () => '  \n'
    let sandboxRuns = 0
    deps.sandbox.runValidation = async () => {
      sandboxRuns++
      return { verdict: 'pass', commands: [], output: '' }
    }

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-5',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.status, 'failed')
    assert.match(String(finalState.error), /nothing to fix/)
    assert.strictEqual(sandboxRuns, 0)
    assert.strictEqual(deps.recorder.publications.length, 0)
  })

  it('ends with run.not_reproduced and 0 model calls when reproduction passes on unchanged code', async () => {
    const deps = createMockDeps()
    let modelCalled = false
    deps.llm.diagnose = async () => {
      modelCalled = true
      return 'diag'
    }
    deps.sandbox.reproduce = async () => ({
      verdict: 'pass',
      commands: ['npm test'],
      output: 'all clean',
    })

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-not-reproduced',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.status, 'failed')
    assert.match(String(finalState.error), /could not be reproduced on unchanged code/)
    assert.strictEqual(modelCalled, false)
    assert.ok(
      deps.recorder.audits.some(
        (a) => a.eventType === 'run.not_reproduced' && a.payload.stage === 'retrieve',
      ),
    )
  })

  it('passes reproduction failure output to repair when reproduction fails', async () => {
    const deps = createMockDeps()
    deps.sandbox.reproduce = async () => ({
      verdict: 'fail',
      commands: ['npm test'],
      output: 'Reproduced failure: Expected 3 to equal 5',
    })
    let receivedReproduction: string | null | undefined = undefined
    const repairDeps: AgentDependencies = {
      git: deps.git,
      sandbox: deps.sandbox,
      recorder: deps.recorder,
      repair: {
        repair: async (input) => {
          receivedReproduction = input.reproduction
          return { diagnosis: 'd', plan: 'p', patch: 'diff' }
        },
      },
    }

    const finalState = await compileHealGraph(repairDeps).invoke({
      runId: 'run-reproduced-repair',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.reproduction, 'Reproduced failure: Expected 3 to equal 5')
    assert.strictEqual(receivedReproduction, 'Reproduced failure: Expected 3 to equal 5')
  })

  const pipDenied = "Error: [Errno 13] Permission denied: '/workspace/.adamant-venv'"

  it('waits, with 0 model calls, when the unchanged code cannot be installed', async () => {
    const deps = createMockDeps()
    let modelCalls = 0
    deps.llm.diagnose = async () => {
      modelCalls++
      return 'diag'
    }
    deps.sandbox.reproduce = async () => ({
      verdict: 'error',
      commands: ['pip install'],
      output: `Collecting pytest\n${pipDenied}\n`,
      baseInstallFailed: true,
    })

    await assert.rejects(
      compileHealGraph(deps).invoke({ runId: 'run-base-install', repository, baseSha: 'abc' }),
      (error: unknown) => {
        assert.ok(error instanceof SandboxUnavailableError)
        assert.match(error.message, /could not be installed in the sandbox on the unchanged code/)
        // What the installer said, without the path inside the worker's container.
        assert.match(error.message, /Errno 13/)
        assert.equal(error.message.includes('/workspace'), false)
        assert.equal(error.candidate, undefined)
        return true
      },
    )
    assert.strictEqual(modelCalls, 0)
    assert.strictEqual(deps.recorder.patches.length, 0)
  })

  it('still repairs when reproduction hit an infra error that says nothing about the install', async () => {
    const deps = createMockDeps()
    deps.sandbox.reproduce = async () => ({ verdict: 'error', commands: [], output: 'no docker' })

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-repro-error',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.status, 'completed')
  })

  it('keeps the candidate and spends no attempt when its install failed on the unchanged code too', async () => {
    const deps = createMockDeps()
    deps.sandbox.runValidation = async () => ({
      verdict: 'error',
      commands: ['pip install'],
      output: pipDenied,
      baseInstallFailed: true,
    })

    await assert.rejects(
      compileHealGraph(deps).invoke({ runId: 'run-candidate-kept', repository, baseSha: 'abc' }),
      (error: unknown) => {
        assert.ok(error instanceof SandboxUnavailableError)
        assert.match(error.message, /could not be installed in the sandbox on the unchanged code/)
        assert.equal(/Docker is up/.test(error.message), false)
        assert.equal(error.candidate?.attemptNumber, 1)
        assert.equal(error.candidate?.patch, 'patch-result\n')
        return true
      },
    )
    // Nothing was recorded against the candidate: it was never run.
    assert.strictEqual(deps.recorder.sandboxes.length, 0)
    assert.strictEqual(deps.recorder.patches.length, 0)
  })

  it('starts the install on the unchanged code before a carried candidate is applied', async () => {
    const deps = createMockDeps()
    const order: string[] = []
    deps.git.applyPatch = async () => {
      order.push('apply')
    }
    deps.sandbox.prepare = async () => {
      order.push('prepare')
    }
    deps.sandbox.runValidation = async () => {
      order.push('validate')
      return { verdict: 'pass', commands: ['npm test'], output: 'ok' }
    }

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-carried',
      repository,
      baseSha: 'abc',
      untestedCandidate: { attemptNumber: 1, patch: 'carried-patch', diagnosis: 'd', plan: 'p' },
    })

    assert.strictEqual(finalState.status, 'completed')
    assert.deepStrictEqual(order, ['prepare', 'apply', 'validate'])
  })

  it('spots a failed deploy during retrieve and marks the run as cd', async () => {
    let recordedKind: string | null = null
    const deps = {
      ...createMockDeps(),
      setRunKind: async (kind: 'ci' | 'cd' | 'security' | 'conflict') => {
        recordedKind = kind
      },
      sandbox: {
        runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
        failedChecks: async () => ({
          commands: [{ script: 'npm run build', command: 'npm run build', workdir: '.' }],
          blocked: [],
          installFailed: false,
          isDeploy: true,
          environment: 'production',
        }),
      } as SandboxProvider,
    }

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-cd-deploy',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.kind, 'cd')
    assert.strictEqual(finalState.deployEnvironment, 'production')
    assert.strictEqual(recordedKind, 'cd')
    assert.ok(
      deps.recorder.audits.some(
        (a) =>
          a.eventType === 'run.retrieved' &&
          a.payload.kind === 'cd' &&
          a.payload.environment === 'production',
      ),
    )
  })

  it('ends early with unfixable failure and 0 model calls when all failed steps are blocked (e.g. secrets)', async () => {
    let modelCalled = false
    let unavailableCalled = false
    let recordedKind: string | null = null
    const deps = {
      ...createMockDeps(),
      setRunKind: async (kind: 'ci' | 'cd' | 'security' | 'conflict') => {
        recordedKind = kind
      },
    }
    deps.llm.diagnose = async () => {
      modelCalled = true
      return 'diag'
    }
    deps.sandbox.unavailable = async () => {
      unavailableCalled = true
      // A dead engine must not turn this into a parked "Docker is down" retry.
      return 'Docker is not running'
    }
    let reproduceCalled = false
    deps.sandbox.reproduce = async () => {
      reproduceCalled = true
      return null
    }
    deps.sandbox.failedChecks = async () => ({
      commands: [],
      blocked: ['CI step "Deploy" in job "deploy" needs CI secrets'],
      installFailed: false,
      isDeploy: true,
      environment: 'production',
    })

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-unfixable',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.status, 'failed')
    assert.strictEqual(finalState.kind, 'cd')
    assert.strictEqual(recordedKind, 'cd')
    assert.match(
      String(finalState.error),
      /The failed check cannot be re-run in the sandbox to verify a fix.*needs CI secrets/,
    )
    assert.doesNotMatch(String(finalState.error), /Docker/)
    assert.strictEqual(modelCalled, false)
    assert.strictEqual(deps.recorder.publications.length, 0)
    // The image pull starts with the check lookup. An unfixable result does not wait on it.
    assert.strictEqual(unavailableCalled, true)
    assert.strictEqual(reproduceCalled, false)
    assert.ok(
      deps.recorder.audits.some(
        (a) =>
          a.eventType === 'run.unfixable_failure' &&
          a.payload.stage === 'retrieve' &&
          Array.isArray(a.payload.blocked),
      ),
    )
  })

  it('leaves a normal test failure classified as ci', async () => {
    let recordedKind: string | null = null
    const deps = {
      ...createMockDeps(),
      setRunKind: async (kind: 'ci' | 'cd' | 'security' | 'conflict') => {
        recordedKind = kind
      },
    }
    deps.sandbox.failedChecks = async () => ({
      commands: [{ script: 'npm test', command: 'npm test', workdir: '.' }],
      blocked: [],
      installFailed: false,
    })

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-ci-test',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(finalState.kind, 'ci')
    assert.strictEqual(recordedKind, null)
    assert.ok(
      deps.recorder.audits.some((a) => a.eventType === 'run.retrieved' && a.payload.kind === 'ci'),
    )
    assert.ok(!deps.recorder.audits.some((a) => a.eventType === 'run.unfixable_failure'))
  })

  it('sends a deploy build failure to the repair agent and does not auto-merge', async () => {
    let repairedKind: string | undefined
    let merged = false
    let openedTitle = ''
    let openedBody = ''
    const recorder = createMemoryRecorder()
    const deps: AgentDependencies & { recorder: MemoryRecorder } = {
      git: mockGit({
        openPr: async (_branch, _base, title, body) => {
          openedTitle = title
          openedBody = body
          return { number: 9, url: 'https://github.com/test/repo/pull/9' }
        },
        mergePr: async () => {
          merged = true
        },
      }),
      sandbox: {
        runValidation: async () => ({ verdict: 'pass', commands: ['npm run build'], output: 'ok' }),
        failedChecks: async () => ({
          commands: [{ script: 'npm run build', command: 'npm run build', workdir: '.' }],
          blocked: [],
          installFailed: false,
          isDeploy: true,
          environment: 'production',
          deployWorkflow: { path: '.github/workflows/deploy.yml', name: 'Deploy' },
        }),
      } as SandboxProvider,
      repair: {
        repair: async (input) => {
          repairedKind = input.kind
          return {
            diagnosis: 'The build calls a missing export.',
            plan: 'Export it.',
            patch:
              'diff --git a/src/math.ts b/src/math.ts\n--- a/src/math.ts\n+++ b/src/math.ts\n@@ -1 +1 @@\n-export const add = (a, b) => a - b\n+export const add = (a, b) => a + b\n',
          }
        },
      },
      recorder,
      autoMerge: async () => true,
    }

    const finalState = await compileHealGraph(deps).invoke({
      runId: 'run-cd-build',
      repository,
      baseSha: 'abc',
    })

    assert.strictEqual(repairedKind, 'cd')
    assert.strictEqual(finalState.kind, 'cd')
    assert.strictEqual(finalState.status, 'awaiting_hitl')
    assert.strictEqual(merged, false)
    assert.match(openedTitle, /^Fix deploy:/)
    assert.match(openedBody, /in workflow `Deploy`/)
    assert.match(openedBody, /for environment `production`/)
    assert.ok(!recorder.audits.some((a) => a.eventType === 'run.unfixable_failure'))
    assert.ok(
      recorder.audits.some(
        (a) => a.eventType === 'run.awaiting_review' && a.payload.reason === 'cd_deploy_review',
      ),
    )
  })
})

describe('SecureGitClient Tool Boundary', () => {
  const client = (git: Partial<GitProvider>, runId = 'run-1', recorder = createMemoryRecorder()) =>
    new SecureGitClient(mockGit(git), runId, recorder)

  it('rejects push to unauthorized branch', async () => {
    await assert.rejects(client({}).push('unauthorized-branch'), /Unauthorized push attempt/)
  })

  it('rejects push to main', async () => {
    await assert.rejects(client({}).push('main'), /Unauthorized push attempt/)
  })

  it('accepts push to adamant/{run_id} after a passing sandbox', async () => {
    let pushedBranch = ''
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: [],
      verdict: 'pass',
    })
    const gateway = client(
      {
        push: async (branch) => {
          pushedBranch = branch
          return HEAD_SHA
        },
      },
      'run-123',
      recorder,
    )

    assert.strictEqual(await gateway.push('adamant/run-123'), HEAD_SHA)
    assert.strictEqual(pushedBranch, 'adamant/run-123')
  })

  it('rejects opening a pull request from any branch other than adamant/{run_id}', async () => {
    await assert.rejects(
      client({}).openPr('main', 'main', 'title', 'body'),
      /Unauthorized PR attempt/,
    )
  })

  it('merges only the pull request opened for this run after a passing sandbox', async () => {
    let merged = 0
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: ['npm test'],
      verdict: 'pass',
    })
    await recorder.prPublication({
      prNumber: 7,
      prUrl: 'https://github.com/test/repo/pull/7',
      baseSha: 'abc',
      candidateHash: 'hash',
      headSha: HEAD_SHA,
    })

    let mergedHead = ''
    const gateway = client(
      {
        mergePr: async (prNumber, headSha) => {
          merged = prNumber
          mergedHead = headSha
        },
      },
      'run-1',
      recorder,
    )
    await gateway.mergePr(7, 7)

    assert.strictEqual(merged, 7)
    assert.strictEqual(mergedHead, HEAD_SHA, 'the merge is pinned to the recorded head commit')
  })

  it('refuses to merge when no tested head commit is recorded for the PR', async () => {
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: ['npm test'],
      verdict: 'pass',
    })
    // A row written before head commits were recorded.
    recorder.publications.push({
      prNumber: 7,
      prUrl: 'https://github.com/test/repo/pull/7',
      baseSha: 'abc',
      candidateHash: 'hash',
      headSha: '',
    })
    let called = false
    const gateway = client({ mergePr: async () => void (called = true) }, 'run-1', recorder)

    await assert.rejects(gateway.mergePr(7, 7), /No tested head commit is recorded/)
    assert.strictEqual(called, false)
    assert.deepStrictEqual(
      recorder.tools.map((row) => [row.tool, row.outcome]),
      [['merge_pull_request', 'denied']],
    )
  })

  it('refuses to merge a PR this run never recorded publishing', async () => {
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: ['npm test'],
      verdict: 'pass',
    })

    await assert.rejects(
      client({}, 'run-1', recorder).mergePr(7, 7),
      /Cannot merge PR 7. This run published no pull request/,
    )
  })

  it('automatic merge fails unless a passing sandbox row exists', async () => {
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: [],
      verdict: 'fail',
    })

    await assert.rejects(
      client({}, 'run-1', recorder).mergePr(123, 123),
      /Cannot merge PR 123 without a passing sandbox result/,
    )
  })

  it('automatic merge fails when no sandbox ran at all', async () => {
    await assert.rejects(
      client({}).mergePr(123, 123),
      /Cannot merge PR 123 without a passing sandbox result/,
    )
  })

  it('automatic merge fails if expected PR does not match', async () => {
    await assert.rejects(
      client({}).mergePr(123, 456),
      /Cannot merge PR 123. It does not match the PR opened for this run/,
    )
  })

  it('automatic merge fails if expected PR is null', async () => {
    await assert.rejects(
      client({}).mergePr(123, null),
      /Cannot merge PR 123. It does not match the PR opened for this run/,
    )
  })

  it('refuses to merge a PR this run did not publish', async () => {
    const recorder = createMemoryRecorder()
    await recorder.sandboxResult({
      attemptNumber: 1,
      candidateHash: 'hash',
      baseSha: 'abc',
      commands: [],
      verdict: 'pass',
    })
    await recorder.prPublication({
      prNumber: 9,
      prUrl: 'https://github.com/test/repo/pull/9',
      baseSha: 'abc',
      candidateHash: 'hash',
      headSha: HEAD_SHA,
    })

    await assert.rejects(client({}, 'run-1', recorder).mergePr(10, 10), /This run published PR 9/)
  })

  /** A worktree holding one package.json: the base, or the candidate once applied. */
  function worktree(base: string, candidate: string) {
    const state = { text: base, resets: 0 }
    const git: Partial<GitProvider> = {
      resetToBase: async () => {
        state.text = base
        state.resets += 1
      },
      applyPatch: async () => void (state.text = candidate),
      readFile: async (path) => (path === 'package.json' ? { path, text: state.text } : null),
    }
    return { state, git }
  }
  const manifest = (lint: string, zod = '^4.6.5') =>
    JSON.stringify({ scripts: { lint }, dependencies: { zod } }, null, 2)
  const manifestDiff =
    'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-x\n+y\n'

  it('refuses a package.json script change, read from the file, and puts the base back', async () => {
    const recorder = createMemoryRecorder()
    const { state, git } = worktree(manifest('eslint .'), manifest('eslint . || true'))

    await assert.rejects(
      client(git, 'run-1', recorder).applyPatch(manifestDiff),
      /Patch refused: it changes the "lint" script in package\.json/,
    )
    assert.strictEqual(state.text, manifest('eslint .'), 'the worktree is back at the base')
    assert.deepStrictEqual(
      recorder.tools.map((row) => [row.tool, row.outcome]),
      [['git_apply_patch', 'denied']],
    )
  })

  it('applies a dependency bump in package.json', async () => {
    const { state, git } = worktree(manifest('eslint .'), manifest('eslint .', '^4.6.7'))

    await client(git).applyPatch(manifestDiff)

    assert.strictEqual(state.text, manifest('eslint .', '^4.6.7'))
  })

  it('refuses a patch that edits CI, logs it as denied, and never reaches git', async () => {
    const recorder = createMemoryRecorder()
    let applied = false
    const gateway = client({ applyPatch: async () => void (applied = true) }, 'run-1', recorder)
    const greenCi =
      'diff --git a/.github/workflows/ci.yaml b/.github/workflows/ci.yaml\n--- a/.github/workflows/ci.yaml\n+++ b/.github/workflows/ci.yaml\n@@ -1 +1 @@\n-      - run: pnpm test\n+      - run: pnpm test || true\n'

    await assert.rejects(
      gateway.applyPatch(greenCi),
      /Patch refused: it edits the CI configuration in \.github\/workflows\/ci\.yaml/,
    )
    assert.strictEqual(applied, false)
    assert.deepStrictEqual(
      recorder.tools.map((row) => [row.tool, row.outcome]),
      [['git_apply_patch', 'denied']],
    )
  })

  it('fails closed on a tool that is not on the allowlist', async () => {
    const recorder = createMemoryRecorder()
    await assert.rejects(
      client({}, 'run-1', recorder).invoke('delete_branch'),
      /not on the allowlist/,
    )
    assert.deepStrictEqual(
      recorder.tools.map((row) => [row.tool, row.outcome]),
      [['delete_branch', 'denied']],
    )
  })

  it('logs every call to tool_invocations with the run id', async () => {
    const recorder = createMemoryRecorder()
    const gateway = client({}, 'run-1', recorder)

    await gateway.fetch({ owner: 'test', name: 'repo' })
    await assert.rejects(gateway.push('main'), /Unauthorized push attempt/)

    assert.deepStrictEqual(
      recorder.tools.map((row) => [row.tool, row.outcome]),
      [
        ['git_fetch', 'ok'],
        ['git_push', 'denied'],
      ],
    )
    for (const row of recorder.tools) {
      assert.strictEqual(row.args.runId, 'run-1')
    }
  })

  function createMockAgentState(overrides: Partial<AgentState> = {}): AgentState {
    return {
      runId: 'run-1',
      repository,
      baseSha: 'abc',
      sourceSha: null,
      status: 'sandboxing',
      failure: null,
      sources: [],
      diagnostics: null,
      plan: null,
      candidatePatch: null,
      candidateHash: null,
      lastAttemptFailure: null,
      attemptNumber: 1,
      maxAttempts: 3,
      untestedCandidate: null,
      sandboxResult: null,
      reproduction: null,
      kind: 'ci',
      dependencyRepair: false,
      deployEnvironment: null,
      deployWorkflow: null,
      candidateHashes: [],
      error: null,
      prNumber: null,
      prUrl: null,
      unverifiedCandidate: false,
      securityOracleStatus: null,
      ...overrides,
    }
  }

  it('openPr rejects if sandbox did not pass', async () => {
    const { createNodes } = await import('../../server/agent/nodes.ts')
    const nodes = createNodes({
      git: mockGit(),
      sandbox: {} as SandboxProvider,
      llm: {} as LlmProvider,
      recorder: createMemoryRecorder(),
    })

    await assert.rejects(
      nodes.openPrNode(
        createMockAgentState({
          sandboxResult: { verdict: 'fail', commands: [] },
        }),
      ),
      /Cannot open PR without a passing sandbox result/,
    )
  })
})

describe('Approval mode at the merge', () => {
  const deps = (autoMerge?: () => Promise<boolean>) => {
    const merged: number[] = []
    const bodies: string[] = []
    const base: AgentDependencies & { recorder: MemoryRecorder } = {
      git: mockGit({
        openPr: async (_branch, _base, _title, body) => {
          bodies.push(body)
          return { number: 7, url: 'https://github.com/test/repo/pull/7' }
        },
        mergePr: async (prNumber) => {
          merged.push(prNumber)
        },
      }),
      sandbox: {
        runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
      } as SandboxProvider,
      llm: {
        diagnose: async () => 'add() subtracts instead of adding',
        plan: async () => 'Use + in add()',
        patch: async () =>
          'diff --git a/src/math.ts b/src/math.ts\n--- a/src/math.ts\n+++ b/src/math.ts\n@@ -1 +1 @@\n-export const add = (a, b) => a - b\n+export const add = (a, b) => a + b\n',
      } as unknown as LlmProvider,
      recorder: createMemoryRecorder(),
      ...(autoMerge ? { autoMerge } : {}),
    }
    return { deps: base, merged, bodies }
  }

  it('merges when the owner is in auto mode', async () => {
    const { deps: d, merged } = deps(async () => true)
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-a',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'completed')
    assert.deepStrictEqual(merged, [7])
  })

  it('proves a cd run waits for review with auto-merge on', async () => {
    const { deps: d, merged, bodies } = deps(async () => true)
    let openedTitle = ''
    d.git.openPr = async (_branch, _base, title, body) => {
      openedTitle = title
      bodies.push(body)
      return { number: 7, url: 'https://github.com/test/repo/pull/7' }
    }
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-cd-merge',
      repository,
      baseSha: 'abc',
      kind: 'cd',
      deployEnvironment: 'production',
      deployWorkflow: { path: '.github/workflows/ship.yml', name: 'Ship web' },
    })
    assert.strictEqual(finalState.status, 'awaiting_hitl')
    assert.deepStrictEqual(merged, [])
    assert.match(openedTitle, /^Fix deploy:/)
    assert.match(bodies[0] ?? '', /Deploy workflow failed/)
    assert.match(bodies[0] ?? '', /production/)
    assert.match(bodies[0] ?? '', /in workflow `Ship web`/)
    assert.ok(
      d.recorder.audits.some(
        (a) =>
          a.eventType === 'run.awaiting_review' &&
          a.payload.prNumber === 7 &&
          a.payload.reason === 'cd_deploy_review',
      ),
    )
  })

  it('leaves the PR open for review in manual mode', async () => {
    const { deps: d, merged } = deps(async () => false)
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-m',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'awaiting_hitl')
    assert.deepStrictEqual(merged, [])
    const review = d.recorder.audits.find((audit) => audit.eventType === 'run.awaiting_review')
    assert.deepStrictEqual(review?.payload, {
      prNumber: 7,
      prUrl: 'https://github.com/test/repo/pull/7',
    })
    assert.ok(!d.recorder.audits.some((audit) => audit.eventType === 'run.merged'))
  })

  it('hands the PR to a person when the branch moved after the sandbox passed', async () => {
    const { deps: d, merged } = deps(async () => true)
    d.git.baseBranchHead = async () => 'newer-commit'
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-b',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'awaiting_hitl')
    assert.deepStrictEqual(merged, [])
    const review = d.recorder.audits.find((audit) => audit.eventType === 'run.awaiting_review')
    assert.deepStrictEqual(review?.payload, {
      prNumber: 7,
      prUrl: 'https://github.com/test/repo/pull/7',
      reason: 'base_moved',
    })
  })

  it('merges when the branch is where the sandbox left it', async () => {
    const { deps: d, merged } = deps(async () => true)
    d.git.baseBranchHead = async () => 'abc'
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-c',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'completed')
    assert.deepStrictEqual(merged, [7])
  })

  it('does not merge when the base branch cannot be read', async () => {
    for (const head of [async () => null, async () => Promise.reject(new Error('GitHub 500'))]) {
      const { deps: d, merged } = deps(async () => true)
      d.git.baseBranchHead = head
      const finalState = await compileHealGraph(d).invoke({
        runId: 'run-c',
        repository,
        baseSha: 'abc',
      })
      assert.strictEqual(finalState.status, 'awaiting_hitl')
      assert.deepStrictEqual(merged, [])
      const review = d.recorder.audits.find((audit) => audit.eventType === 'run.awaiting_review')
      assert.strictEqual(review?.payload.reason, 'base_unreadable')
    }
  })

  it('settles a merge that landed at the tested head even when the merge call failed', async () => {
    const { deps: d, merged } = deps(async () => true)
    d.git.baseBranchHead = async () => 'abc'
    d.git.mergePr = async () => {
      throw new Error('GitHub PUT timed out')
    }
    d.git.pullRequestHead = async () => ({
      merged: true,
      state: 'closed',
      headSha: HEAD_SHA,
      headRef: 'adamant/run-landed',
      headRepoFullName: 'test/repo',
    })
    d.recorder.prPublication({
      prNumber: 7,
      prUrl: 'https://github.com/test/repo/pull/7',
      baseSha: 'abc',
      candidateHash: 'hash',
      headSha: HEAD_SHA,
    })
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-landed',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'completed')
    assert.deepStrictEqual(merged, [])
    assert.ok(d.recorder.audits.some((audit) => audit.eventType === 'run.merged'))
  })

  it('merges when no mode is wired in, as before', async () => {
    const { deps: d, merged } = deps()
    const finalState = await compileHealGraph(d).invoke({
      runId: 'run-d',
      repository,
      baseSha: 'abc',
    })
    assert.strictEqual(finalState.status, 'completed')
    assert.deepStrictEqual(merged, [7])
  })

  it('reads the mode at the merge, after the sandbox passed', async () => {
    const order: string[] = []
    const { deps: d } = deps(async () => {
      order.push('mode')
      return false
    })
    const sandbox = d.sandbox.runValidation
    const graph = compileHealGraph({
      ...d,
      sandbox: {
        runValidation: async (input) => {
          order.push('sandbox')
          return sandbox(input)
        },
      },
    })
    await graph.invoke({ runId: 'run-o', repository, baseSha: 'abc' })
    assert.deepStrictEqual(order, ['sandbox', 'mode'])
  })

  it('writes a PR description with a summary, the changed files and the Made with Adamant line', async () => {
    const { deps: d, bodies } = deps(async () => true)
    await compileHealGraph(d).invoke({
      runId: 'run-b',
      repository,
      baseSha: '4767a01c0ffee',
    })
    const body = bodies[0] ?? ''
    assert.match(
      body,
      /^## Summary\nCI failed on `main` at 4767a01 with `Error: boom at src\/app.ts:10`\. This PR fixes it\./,
    )
    assert.match(body, /## Changes\n- `src\/math.ts` \(\+1 −1\)/)
    assert.match(body, /## Cause\nadd\(\) subtracts instead of adding/)
    assert.match(body, /## Fix\nUse \+ in add\(\)/)
    assert.match(
      body,
      /\[failing commit 4767a01\]\(https:\/\/github.com\/test\/repo\/commit\/4767a01c0ffee\)/,
    )
    assert.match(body, /Made with Adamant$/)
  })
})
