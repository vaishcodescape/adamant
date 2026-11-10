import { describe, it } from 'node:test'
import * as assert from 'node:assert'
import { compileHealGraph } from '../../server/agent/graph.ts'
import {
  type AgentDependencies,
  type BaseStatus,
  type GitProvider,
  type Reproduction,
  RunBudgetExceededError,
  type SandboxProvider,
  type LlmProvider,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder, type MemoryRecorder } from '../../server/agent/recorder.ts'
import { SecureGitClient } from '../../server/agent/tools.ts'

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

  it('stops the run, without another attempt, when the budget is spent', async () => {
    let repairs = 0
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: mockGit(),
      sandbox: { runValidation: async () => ({ verdict: 'pass', commands: [], output: '' }) },
      recorder,
      repair: {
        repair: async () => {
          repairs += 1
          throw new RunBudgetExceededError('this run used its 100 token allowance')
        },
      },
    })

    const finalState = await graph.invoke({ runId: 'run-b', repository, baseSha: 'abc' })

    assert.strictEqual(repairs, 1)
    assert.strictEqual(finalState.status, 'failed')
    assert.match(finalState.error ?? '', /100 token allowance/)
    assert.ok(recorder.audits.some((row) => row.eventType === 'run.budget_exceeded'))
  })

  describe('a default branch that moved', () => {
    const moving = (statuses: readonly BaseStatus[]) => {
      let checks = 0
      let merges = 0
      let pushes = 0
      let models = 0
      const deps = {
        ...createMockDeps(),
        git: mockGit({
          baseStatus: async () => statuses[Math.min(checks++, statuses.length - 1)] ?? 'current',
          push: async () => {
            pushes += 1
            return HEAD_SHA
          },
          mergePr: async () => {
            merges += 1
          },
        }),
      }
      deps.llm.diagnose = async () => {
        models += 1
        return 'diagnostics-result'
      }
      return { deps, merges: () => merges, pushes: () => pushes, models: () => models }
    }
    const events = (deps: { recorder: MemoryRecorder }) =>
      deps.recorder.audits.map((row) => row.eventType)
    const run = { runId: 'run-m', repository, baseSha: 'abc' }

    it('merges when it never moved', async () => {
      const { deps, merges } = moving(['current'])
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'completed')
      assert.strictEqual(merges(), 1)
    })

    it('stops before spending anything when it already moved', async () => {
      const { deps, models, pushes } = moving(['moved'])
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'failed')
      assert.strictEqual(models(), 0)
      assert.strictEqual(pushes(), 0)
      assert.ok(events(deps).includes('run.base_moved'))
    })

    it('marks the run superseded when the new commit is green', async () => {
      const { deps } = moving(['superseded'])
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'failed')
      assert.match(finalState.error ?? '', /no longer needs a fix/)
      assert.ok(events(deps).includes('run.superseded'))
    })

    it('pushes nothing when it moved during the repair', async () => {
      const { deps, pushes } = moving(['current', 'moved'])
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'failed')
      assert.strictEqual(pushes(), 0)
      assert.deepStrictEqual(deps.recorder.publications, [])
    })

    it('leaves the PR for a person when it moved after the PR opened', async () => {
      const { deps, merges, pushes } = moving(['current', 'current', 'moved'])
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'awaiting_hitl')
      assert.strictEqual(pushes(), 1)
      assert.strictEqual(merges(), 0)
      const audit = deps.recorder.audits.find((row) => row.eventType === 'run.awaiting_review')
      assert.strictEqual(audit?.payload.reason, 'base_moved')
    })

    it('does not merge when the check itself fails', async () => {
      let checks = 0
      const deps = {
        ...createMockDeps(),
        git: mockGit({
          baseStatus: async () => {
            checks += 1
            if (checks < 3) return 'current'
            throw new Error('GitHub GET failed: 502')
          },
        }),
      }
      const finalState = await compileHealGraph(deps).invoke(run)
      assert.strictEqual(finalState.status, 'failed')
      assert.ok(events(deps).includes('run.merge_failed'))
    })

    it('logs each check through the gateway with the run id', async () => {
      const { deps } = moving(['current'])
      await compileHealGraph(deps).invoke(run)
      assert.ok(deps.recorder.tools.some((row) => row.tool === 'git_base_status'))
    })
  })

  describe('reproducing the failure first', () => {
    const reproducing = (seen: Reproduction) => {
      let models = 0
      const focuses: (readonly string[] | undefined)[] = []
      let resets = 0
      const deps = {
        ...createMockDeps(),
        git: mockGit({
          getFailureLogs: async () => 'FAIL src/sum.test.ts > sum > adds',
          resetToBase: async () => {
            resets += 1
          },
        }),
      }
      deps.llm.diagnose = async () => {
        models += 1
        return 'diagnostics-result'
      }
      deps.sandbox.reproduce = async (input) => {
        focuses.push(input.focus)
        return seen
      }
      return { deps, models: () => models, focuses, resets: () => resets }
    }
    const run = { runId: 'run-r', repository, baseSha: 'abc' }

    it('goes on to the repair once the sandbox has seen the failure', async () => {
      const { deps, models, resets } = reproducing({
        status: 'reproduced',
        commands: ['npm run lint'],
        output: 'no-undef',
        durationMs: 40,
      })

      const finalState = await compileHealGraph(deps).invoke(run)

      assert.strictEqual(finalState.status, 'completed')
      assert.strictEqual(models(), 1)
      assert.ok(resets() >= 1, 'what the commands wrote is gone before the repair reads the code')
      const audit = deps.recorder.audits.find((row) => row.eventType === 'run.reproduced')
      assert.deepStrictEqual(audit?.payload, {
        stage: 'reproduce',
        commands: ['npm run lint'],
        durationMs: 40,
      })
    })

    it('hands the failing tests to the sandbox', async () => {
      const { deps, focuses } = reproducing({ status: 'reproduced', commands: [], output: '' })

      await compileHealGraph(deps).invoke(run)

      assert.deepStrictEqual(focuses, [['src/sum.test.ts > sum > adds']])
    })

    it('stops before any model, patch, sandbox row or PR when it passes', async () => {
      const { deps, models } = reproducing({
        status: 'passed',
        commands: ['npm run lint'],
        output: 'clean',
      })

      const finalState = await compileHealGraph(deps).invoke(run)

      assert.strictEqual(finalState.status, 'failed')
      assert.match(finalState.error ?? '', /flaky/)
      assert.strictEqual(models(), 0)
      assert.deepStrictEqual(deps.recorder.patches, [])
      assert.deepStrictEqual(deps.recorder.sandboxes, [], 'it must not satisfy the merge gate')
      assert.deepStrictEqual(deps.recorder.publications, [])
      const audit = deps.recorder.audits.find((row) => row.eventType === 'run.not_reproduced')
      assert.strictEqual(audit?.payload.reason, 'passed')
    })

    it('says which step could not be checked, with secrets masked', async () => {
      const token = `ghs_${'a'.repeat(24)}`
      const { deps } = reproducing({
        status: 'blocked',
        commands: [],
        output: `CI step "Deploy --token ${token}" needs CI secrets`,
      })

      const finalState = await compileHealGraph(deps).invoke(run)

      assert.strictEqual(finalState.status, 'failed')
      assert.match(finalState.error ?? '', /needs CI secrets/)
      assert.doesNotMatch(finalState.error ?? '', /ghs_/)
    })

    for (const status of ['install_failed', 'missing_command', 'timeout', 'error'] as const) {
      it(`stops on ${status}`, async () => {
        const { deps, models } = reproducing({ status, commands: [], output: '' })

        const finalState = await compileHealGraph(deps).invoke(run)

        assert.strictEqual(finalState.status, 'failed')
        assert.strictEqual(models(), 0)
      })
    }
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

  it('openPr rejects if sandbox did not pass', async () => {
    const { createNodes } = await import('../../server/agent/nodes.ts')
    const nodes = createNodes({
      git: mockGit(),
      sandbox: {} as SandboxProvider,
      llm: {} as LlmProvider,
      recorder: createMemoryRecorder(),
    })

    await assert.rejects(
      nodes.openPrNode({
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
        sandboxResult: { verdict: 'fail', commands: [] },
        error: null,
        prNumber: null,
        prUrl: null,
      }),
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
