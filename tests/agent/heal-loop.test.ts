import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileHealGraph } from '../../server/agent/graph.ts'
import {
  type GitProvider,
  type LlmProvider,
  LlmTruncatedError,
  type SandboxOutcome,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder, type MemoryRecorder } from '../../server/agent/recorder.ts'

/**
 * One red build healed without a human: diagnose, patch, prove it in the
 * sandbox, open the PR, merge it. The fake git provider below stands in for
 * GitHub, but every gate the real run passes through is the real one.
 */
const repository = {
  owner: 'acme',
  name: 'eval',
  installationId: '42',
  defaultBranch: 'main',
}

const failingLog = [
  'not ok 1 - sum adds two numbers',
  '  AssertionError: Expected 3 to equal 5',
  '      at src/sum.ts:4:11',
].join('\n')

/** What the fake push reports as the commit it sent. */
const PUSHED_SHA = 'feed'.repeat(10)

type Journal = {
  calls: string[]
  branches: string[]
  merged: number[]
  mergedHeads: string[]
  prBase: string[]
  applied: string[]
}

function fakeGit(journal: Journal, overrides: Partial<GitProvider> = {}): GitProvider {
  return {
    fetch: async () => void journal.calls.push('fetch'),
    checkout: async () => void journal.calls.push('checkout'),
    applyPatch: async (patch) => {
      journal.calls.push('applyPatch')
      journal.applied.push(patch)
    },
    commit: async () => void journal.calls.push('commit'),
    push: async (branch) => {
      journal.calls.push('push')
      journal.branches.push(branch)
      return PUSHED_SHA
    },
    openPr: async (_branch, base) => {
      journal.calls.push('openPr')
      journal.prBase.push(base)
      return { number: 77, url: 'https://github.com/acme/eval/pull/77' }
    },
    mergePr: async (prNumber, headSha) => {
      journal.calls.push('mergePr')
      journal.merged.push(prNumber)
      journal.mergedHeads.push(headSha)
    },
    getFailureLogs: async () => failingLog,
    conflictStillActive: async () => true,
    readFile: async (fromLog) =>
      fromLog === 'src/sum.ts'
        ? { path: 'src/sum.ts', text: 'export function sum(a, b) {\n  return a - b\n}\n' }
        : null,
    resetToBase: async () => {},
    listFiles: async () => ['package.json', 'src/sum.ts'],
    search: async () => '',
    ...overrides,
  }
}

function journal(): Journal {
  return { calls: [], branches: [], merged: [], mergedHeads: [], prBase: [], applied: [] }
}

function scriptedLlm(patches: readonly string[], seen: Parameters<LlmProvider['patch']>[0][] = []) {
  let index = 0
  return {
    diagnose: async () => 'Assertion in src/sum.ts returns the wrong total.',
    plan: async () => 'Fix the addition in src/sum.ts.',
    patch: async (input: Parameters<LlmProvider['patch']>[0]) => {
      seen.push(input)
      return patches[Math.min(index++, patches.length - 1)] ?? 'diff'
    },
  }
}

function sandboxScript(outcomes: readonly SandboxOutcome[]) {
  let index = 0
  return {
    runValidation: async () =>
      outcomes[Math.min(index++, outcomes.length - 1)] ?? {
        verdict: 'fail' as const,
        commands: [],
        output: '',
      },
  }
}

const pass: SandboxOutcome = {
  verdict: 'pass',
  exitCode: 0,
  commands: ['npm ci', 'npm test'],
  output: '1..2\nok 1\nok 2',
}
const fail: SandboxOutcome = {
  verdict: 'fail',
  exitCode: 1,
  commands: ['npm ci', 'npm test'],
  output: 'not ok 1 - sum adds two numbers',
}

describe('autonomous heal loop', () => {
  it('heals a red build end to end with no human step', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['--- a/src/sum.ts\n+++ b/src/sum.ts\n']),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-77', repository, baseSha: 'deadbeef' })

    assert.equal(finalState.status, 'completed')
    assert.deepEqual(log.calls, [
      'fetch',
      'checkout',
      'applyPatch',
      'commit',
      'push',
      'openPr',
      'mergePr',
    ])
    assert.deepEqual(log.branches, ['adamant/run-77'])
    assert.deepEqual(log.prBase, ['main'], 'a PR bases on a branch, never on the failing SHA')
    assert.deepEqual(log.merged, [77])
    assert.deepEqual(log.mergedHeads, [PUSHED_SHA], 'the merge is pinned to the pushed commit')
    assert.equal(recorder.publications[0]?.headSha, PUSHED_SHA)
    assert.deepEqual(
      recorder.audits.map((row) => row.eventType),
      [
        'run.retrieved',
        'run.diagnosing',
        'run.diagnosed',
        'run.planning',
        'run.planned',
        'run.patching',
        'run.patched',
        'run.sandboxing',
        'run.sandboxed',
        'run.publishing',
        'run.pr_opened',
        'run.merged',
      ],
    )
  })

  it('retries after a failing candidate and only pushes once it passes', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([fail, pass]),
      llm: scriptedLlm(['first candidate', 'second candidate']),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-78', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    assert.equal(finalState.attemptNumber, 2)
    assert.equal(log.calls.filter((call) => call === 'push').length, 1)
    assert.deepEqual(log.applied, ['first candidate\n', 'second candidate\n'])
    assert.deepEqual(
      recorder.sandboxes.map((row) => row.verdict),
      ['fail', 'pass'],
    )
    assert.deepEqual(
      recorder.patches.map((row) => row.outcome),
      ['failed_validation', 'success'],
    )
  })

  it('treats a diff that will not apply as a spent attempt, not a crash', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    let applies = 0
    const graph = compileHealGraph({
      git: fakeGit(log, {
        applyPatch: async (patch) => {
          applies += 1
          if (applies === 1) throw new Error('error: patch does not apply')
          log.applied.push(patch)
        },
      }),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['malformed diff', 'good diff']),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-79', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    assert.equal(finalState.attemptNumber, 2)
    assert.deepEqual(
      recorder.patches.map((row) => row.outcome),
      ['generation_error', 'success'],
    )
    assert.deepEqual(log.applied, ['good diff\n'])
  })

  it('refuses a candidate that deletes the failing test, and tells the next attempt why', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const deleteTheTest = [
      'diff --git a/src/sum.test.ts b/src/sum.test.ts',
      'deleted file mode 100644',
      '--- a/src/sum.test.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      "-it('adds two numbers', () => {})",
    ].join('\n')
    const fix = '--- a/src/sum.ts\n+++ b/src/sum.ts\n@@ -1 +1 @@\n-a - b\n+a + b\n'
    const seen: Parameters<LlmProvider['patch']>[0][] = []
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm([deleteTheTest, fix], seen),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-81', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    assert.deepEqual(log.applied, [fix], 'the refused diff never reached the worktree')
    // The second attempt is told the refusal itself, not "did not apply".
    assert.match(
      String(seen[1]?.previousAttempt?.failure),
      /^Patch refused: it deletes the test file/,
    )
    assert.equal(recorder.patches[0]?.outcome, 'generation_error')
    assert.match(
      String(recorder.patches[0]?.failureReason),
      /^Patch refused: it deletes the test file src\/sum\.test\.ts/,
    )
    assert.deepEqual(
      recorder.tools.filter((row) => row.tool === 'git_apply_patch').map((row) => row.outcome),
      ['denied', 'ok'],
    )
  })

  it('clears the last sandbox verdict when the next diff does not apply', async () => {
    let applies = 0
    const graph = compileHealGraph({
      git: fakeGit(journal(), {
        applyPatch: async () => {
          applies += 1
          if (applies === 2) throw new Error('error: patch does not apply')
        },
      }),
      sandbox: sandboxScript([fail]),
      llm: scriptedLlm(['first', 'second']),
      recorder: createMemoryRecorder(),
    })

    const finalState = await graph.invoke({ runId: 'run-79b', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'failed')
    assert.equal(finalState.sandboxResult, null, 'attempt 1 verdict must not outlive attempt 2')
  })

  it('spends an attempt on a cut-off patch reply and tells the model why', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const seen: Parameters<LlmProvider['patch']>[0][] = []
    let patchCalls = 0
    const llm: LlmProvider = {
      ...scriptedLlm([]),
      patch: async (input) => {
        seen.push(input)
        patchCalls += 1
        if (patchCalls === 1) throw new LlmTruncatedError('max_output_tokens')
        return 'good diff'
      },
    }
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([pass]),
      llm,
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-79e', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    assert.equal(finalState.attemptNumber, 2)
    assert.deepEqual(
      recorder.patches.map((row) => row.outcome),
      ['generation_error', 'success'],
    )
    assert.match(String(recorder.patches[0]?.failureReason), /cut off .*max_output_tokens/)
    assert.match(String(seen[1]?.previousAttempt?.failure), /cut off/)
    assert.equal(seen[1]?.previousAttempt?.patch, '', 'no fragment is shown as a rejected diff')
    assert.deepEqual(log.applied, ['good diff\n'], 'the fragment never reaches git apply')
  })

  it('does not run the sandbox again on a candidate identical to the rejected one', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    let sandboxRuns = 0
    const seen: Parameters<LlmProvider['patch']>[0][] = []
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: {
        runValidation: async () => {
          sandboxRuns += 1
          return fail
        },
      },
      llm: scriptedLlm(['same diff', 'same diff'], seen),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-79d', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'failed')
    assert.equal(sandboxRuns, 1, 'the second, identical candidate is not validated again')
    assert.equal(finalState.attemptNumber, 2, 'it still counts as a spent attempt')
    assert.deepEqual(
      recorder.patches.map((row) => [row.outcome, row.failureReason]),
      [
        ['failed_validation', 'sandbox fail\nnot ok 1 - sum adds two numbers'],
        ['generation_error', 'identical to rejected candidate 1'],
      ],
    )
    assert.match(String(seen[1]?.previousAttempt?.failure), /not ok 1 - sum adds two numbers/)
    assert.equal(log.calls.includes('push'), false)
  })

  it('shows the model the source the failure points at', async () => {
    const seen: Parameters<LlmProvider['patch']>[0][] = []
    const graph = compileHealGraph({
      git: fakeGit(journal()),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['```diff\n--- a/src/sum.ts\n+++ b/src/sum.ts\n```'], seen),
      recorder: createMemoryRecorder(),
    })

    const finalState = await graph.invoke({ runId: 'run-79c', repository, baseSha: 'abc' })

    assert.deepEqual(
      seen[0]?.sources.map((source) => [source.path, source.startLine]),
      [['src/sum.ts', 1]],
    )
    assert.match(seen[0]?.sources[0]?.text ?? '', /return a - b/)
    assert.equal(finalState.candidatePatch, '--- a/src/sum.ts\n+++ b/src/sum.ts\n')
  })

  it('gives up without opening a PR when every candidate fails', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([fail]),
      llm: scriptedLlm(['a', 'b']),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-80', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'failed')
    assert.match(String(finalState.error), /without a passing sandbox/)
    assert.equal(log.calls.includes('push'), false)
    assert.equal(log.calls.includes('openPr'), false)
    assert.equal(log.merged.length, 0)
    assert.equal(recorder.publications.length, 0)
  })

  it('refuses to merge when the sandbox row was never persisted', async () => {
    const log = journal()
    const recorder: MemoryRecorder = createMemoryRecorder()
    // A recorder that accepts the write but never surfaces a verdict stands in
    // for a sandbox row that did not commit. The merge gate reads the row back.
    const blind = { ...recorder, latestSandboxVerdict: async () => null }

    const graph = compileHealGraph({
      git: fakeGit(log),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder: blind,
    })

    const finalState = await graph.invoke({ runId: 'run-81', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'failed')
    assert.match(String(finalState.error), /without a passing sandbox result/)
    assert.equal(log.merged.length, 0)
    assert.equal(log.calls.includes('push'), false)
    assert.equal(log.calls.includes('openPr'), false)
  })

  it('writes an audit trail and a tool log for the whole run', async () => {
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(journal()),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder,
    })

    await graph.invoke({ runId: 'run-82', repository, baseSha: 'abc' })

    const tools = recorder.tools.map((row) => row.tool)
    // The checkout and the log download overlap, so only their set is fixed.
    assert.deepEqual(tools.slice(0, 3).sort(), ['get_failure_logs', 'git_checkout', 'git_fetch'])
    assert.deepEqual(tools.slice(3), [
      'git_read_file',
      'git_apply_patch',
      'git_commit',
      'git_push',
      'open_pull_request',
      'merge_pull_request',
    ])
    assert.ok(recorder.tools.every((row) => row.outcome === 'ok'))
    assert.ok(recorder.tools.every((row) => row.args.runId === 'run-82'))
  })

  it('runs the failing tests first on every candidate, including the first', async () => {
    const inputs: { attemptNumber: number; focus?: readonly string[] }[] = []
    const sandbox = {
      runValidation: async (input: { attemptNumber: number; focus?: readonly string[] }) => {
        inputs.push(input)
        return inputs.length === 1 ? fail : pass
      },
    }
    const graph = compileHealGraph({
      git: fakeGit(journal()),
      sandbox,
      llm: scriptedLlm(['first', 'second']),
      recorder: createMemoryRecorder(),
    })

    const finalState = await graph.invoke({ runId: 'run-84', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    assert.deepEqual(
      inputs.map((input) => [input.attemptNumber, input.focus]),
      [
        [1, ['sum adds two numbers']],
        [2, ['sum adds two numbers']],
      ],
    )
  })

  it('downloads the failure log while the checkout is still fetching', async () => {
    const order: string[] = []
    let releaseFetch = () => {}
    const fetching = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })
    const graph = compileHealGraph({
      git: fakeGit(journal(), {
        fetch: async () => {
          order.push('fetch:start')
          await fetching
          order.push('fetch:end')
        },
        getFailureLogs: async () => {
          order.push('logs')
          releaseFetch()
          return failingLog
        },
      }),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder: createMemoryRecorder(),
    })

    const finalState = await graph.invoke({ runId: 'run-83', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'completed')
    // Had the log waited for the fetch, the fetch would never have been released.
    assert.deepEqual(order, ['fetch:start', 'logs', 'fetch:end'])
  })

  it('keeps a token out of the tool log even if one reaches a tool argument', async () => {
    const recorder = createMemoryRecorder()
    await recorder.toolInvocation({
      tool: 'git_push',
      args: { remote: 'https://x-access-token:ghs_abcdefghijklmnopqrst@github.com/acme/eval.git' },
      outcome: 'ok',
      startedAt: new Date(),
    })

    assert.equal(String(recorder.tools[0]?.args.remote).includes('ghs_'), false)
    assert.match(String(recorder.tools[0]?.args.remote), /\[redacted\]/)
  })

  it('records stage telemetry with non-negative durations and stage labels', async () => {
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(journal()),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder,
    })

    await graph.invoke({ runId: 'run-stage-telemetry', repository, baseSha: 'abc' })

    const events = recorder.audits.map((a) => a.eventType)
    assert.ok(events.includes('run.diagnosing'))
    assert.ok(events.includes('run.diagnosed'))
    assert.ok(events.includes('run.planning'))
    assert.ok(events.includes('run.planned'))
    assert.ok(events.includes('run.patching'))
    assert.ok(events.includes('run.patched'))
    assert.ok(events.includes('run.sandboxing'))
    assert.ok(events.includes('run.sandboxed'))
    assert.ok(events.includes('run.publishing'))
    assert.ok(events.includes('run.pr_opened'))

    // Verify stage labels and non-negative durations
    for (const eventType of [
      'run.diagnosed',
      'run.planned',
      'run.patched',
      'run.pr_opened',
      'run.retrieved',
    ]) {
      const event = recorder.audits.find((a) => a.eventType === eventType)
      assert.ok(event, `missing event ${eventType}`)
      const payload = event.payload as Record<string, unknown>
      assert.equal(typeof payload.durationMs, 'number', `${eventType} durationMs must be a number`)
      assert.ok((payload.durationMs as number) >= 0, `${eventType} durationMs must be non-negative`)
      assert.equal(typeof payload.stage, 'string', `${eventType} stage must be a string`)
    }
  })

  it('does not emit run.patched when diff application fails', async () => {
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(journal(), {
        applyPatch: async () => {
          throw new Error('patch does not apply')
        },
      }),
      sandbox: sandboxScript([fail]),
      llm: scriptedLlm(['invalid diff', 'second diff']),
      recorder,
    })

    await graph.invoke({ runId: 'run-failed-patch', repository, baseSha: 'abc' })

    const events = recorder.audits.map((a) => a.eventType)
    // run.patching was emitted, but never run.patched for the failing attempt
    assert.ok(events.includes('run.patching'))
    assert.equal(events.filter((e) => e === 'run.patched').length, 0)
    // No publish events should have occurred
    assert.equal(events.includes('run.publishing'), false)
    assert.equal(events.includes('run.pr_opened'), false)
  })

  it('emits retry stages with incremented attempt numbers', async () => {
    const recorder = createMemoryRecorder()
    const graph = compileHealGraph({
      git: fakeGit(journal()),
      sandbox: sandboxScript([fail, pass]),
      llm: scriptedLlm(['first diff', 'second diff']),
      recorder,
    })

    await graph.invoke({ runId: 'run-retries', repository, baseSha: 'abc' })

    const patchings = recorder.audits.filter((a) => a.eventType === 'run.patching')
    assert.equal(patchings.length, 2)
    assert.equal((patchings[0]?.payload as Record<string, unknown>).attempt, 1)
    assert.equal((patchings[1]?.payload as Record<string, unknown>).attempt, 2)

    const sandboxings = recorder.audits.filter((a) => a.eventType === 'run.sandboxing')
    assert.equal(sandboxings.length, 2)
    assert.equal((sandboxings[0]?.payload as Record<string, unknown>).attempt, 1)
    assert.equal((sandboxings[1]?.payload as Record<string, unknown>).attempt, 2)
  })

  it('fails the run and audits run.merge_failed when mergePr encounters a merge conflict or failure', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    const mergeFailure = new Error('GitHub PUT /repos/acme/eval/pulls/77/merge failed: 405')
    const graph = compileHealGraph({
      git: fakeGit(log, {
        mergePr: async () => {
          log.calls.push('mergePr')
          throw mergeFailure
        },
      }),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder,
    })

    const finalState = await graph.invoke({ runId: 'run-83', repository, baseSha: 'abc' })

    assert.equal(finalState.status, 'failed')
    assert.notEqual(finalState.status, 'completed')
    assert.match(String(finalState.error), /405/)
    assert.equal(log.merged.length, 0)

    // Audits must record merge failure, and not report success
    const mergeAudit = recorder.audits.find((row) => row.eventType === 'run.merge_failed')
    assert.ok(mergeAudit, 'run.merge_failed audit event must be recorded')
    assert.equal(mergeAudit?.payload.prNumber, 77)
    assert.match(String(mergeAudit?.payload.error), /405/)
    assert.equal(
      recorder.audits.some((row) => row.eventType === 'run.merged'),
      false,
    )

    // The merge tool invocation must record an error outcome
    const mergeTool = recorder.tools.find((row) => row.tool === 'merge_pull_request')
    assert.ok(mergeTool, 'merge_pull_request tool invocation must be recorded')
    assert.equal(mergeTool.outcome, 'error')
    assert.match(String(mergeTool.errorMessage), /405/)
  })

  it('completes the run without fetch or checkout when a conflict repair is no longer active', async () => {
    const log = journal()
    const recorder = createMemoryRecorder()
    let checkedActive = false
    let fetchCalled = false
    let checkoutCalled = false

    const graph = compileHealGraph({
      git: fakeGit(log, {
        conflictStillActive: async () => {
          checkedActive = true
          return false
        },
        fetch: async () => {
          fetchCalled = true
        },
        checkout: async () => {
          checkoutCalled = true
        },
      }),
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder,
    })

    const finalState = await graph.invoke({
      runId: 'run-conflict-resolved',
      repository,
      kind: 'conflict',
      baseSha: 'abc',
    })

    assert.equal(finalState.status, 'completed')
    assert.match(String(finalState.error), /Conflict was resolved externally/)
    assert.equal(checkedActive, true, 'must check conflictStillActive')
    assert.equal(fetchCalled, false, 'must not call fetch')
    assert.equal(checkoutCalled, false, 'must not call checkout')

    const audit = recorder.audits.find((row) => row.eventType === 'run.conflict_resolved')
    assert.ok(audit, 'must record run.conflict_resolved audit event')
    assert.equal(audit?.payload.stage, 'retrieve')
  })

  it('fails the run gracefully and audits run.conflict_check_failed when conflictStillActive is missing', async () => {
    const recorder = createMemoryRecorder()
    let fetchCalled = false
    let checkoutCalled = false

    // Git provider without the conflictStillActive method
    const git = fakeGit(journal(), {
      fetch: async () => {
        fetchCalled = true
      },
      checkout: async () => {
        checkoutCalled = true
      },
    })
    delete (git as Partial<GitProvider>).conflictStillActive

    const graph = compileHealGraph({
      git,
      sandbox: sandboxScript([pass]),
      llm: scriptedLlm(['diff']),
      recorder,
    })

    const finalState = await graph.invoke({
      runId: 'run-conflict-missing',
      repository,
      kind: 'conflict',
      baseSha: 'abc',
    })

    assert.equal(finalState.status, 'failed')
    assert.match(
      String(finalState.error),
      /Conflict run initialized without conflictStillActive support/,
    )
    assert.equal(fetchCalled, false, 'must not call fetch')
    assert.equal(checkoutCalled, false, 'must not call checkout')
    assert.equal(
      recorder.audits.some((row) => row.eventType === 'run.conflict_resolved'),
      false,
      'must not emit run.conflict_resolved',
    )

    const audit = recorder.audits.find((row) => row.eventType === 'run.conflict_check_failed')
    assert.ok(audit, 'must record run.conflict_check_failed audit event')
    assert.equal(audit?.payload.stage, 'retrieve')
    assert.match(
      String(audit?.payload.error),
      /Conflict run initialized without conflictStillActive support/,
    )
  })
})
