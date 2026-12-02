import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { AIMessage, ToolMessage } from '@langchain/core/messages'
import { MemorySaver } from '@langchain/langgraph-checkpoint'
import { getCurrentRunTree } from 'langsmith/traceable'
import {
  createDeepRepair,
  createHealRepair,
  compileDeepHealGraph,
  deepModel,
} from '../../server/agent/deep.ts'
import {
  LlmTruncatedError,
  type GitProvider,
  type SandboxProvider,
} from '../../server/agent/deps.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { SecureGitClient } from '../../server/agent/tools.ts'
import { ScriptedDeepModel, call, finalRepair } from '../helpers/deep-model.ts'

const GOOD =
  'diff --git a/src/sum.ts b/src/sum.ts\n--- a/src/sum.ts\n+++ b/src/sum.ts\n@@ -1 +1 @@\n-export const sum = (a, b) => a - b\n+export const sum = (a, b) => a + b\n'
const BAD = GOOD.replace('a + b', 'a * b')
const SECRET = 'ghp_abcdefghijklmnopqrstuv'
const input = {
  failure: {
    firstError: 'Expected 3 to equal 5',
    location: 'src/sum.ts:1',
    failingTests: ['sum adds'],
    excerpt: 'Expected 3 to equal 5',
  },
  sources: [],
  previousAttempt: null,
}

function fixture(verdicts: ('pass' | 'fail')[] = ['pass']) {
  const recorder = createMemoryRecorder()
  const journal = {
    applied: [] as string[],
    resets: 0,
    reads: [] as string[],
    published: [] as string[],
    focus: [] as (readonly string[] | undefined)[],
  }
  const git: GitProvider = {
    fetch: async () => {},
    checkout: async () => {},
    applyPatch: async (patch) => {
      journal.applied.push(patch)
    },
    resetToBase: async () => {
      journal.resets++
    },
    commit: async () => {
      journal.published.push('commit')
    },
    push: async () => {
      journal.published.push('push')
      return 'ab12'.repeat(10)
    },
    openPr: async () => {
      journal.published.push('pr')
      return { number: 42, url: 'https://example.com/pr/42' }
    },
    mergePr: async () => {
      journal.published.push('merge')
    },
    getFailureLogs: async () => 'AssertionError: Expected 3 to equal 5 at src/sum.ts:1',
    listFiles: async () => ['src/sum.ts', 'test/sum.test.ts'],
    readFile: async (path) => {
      journal.reads.push(path)
      return { path, text: `export const sum = (a, b) => a - b\n// ${SECRET}` }
    },
    search: async () => `src/sum.ts:1:export const sum = (a, b) => a - b ${SECRET}`,
    conflictStillActive: async () => {
      throw new Error('conflictStillActive is not supported for this test double')
    },
  }
  const sandbox: SandboxProvider = {
    runValidation: async ({ focus }) => {
      const verdict = verdicts[Math.min(journal.focus.length, verdicts.length - 1)] ?? 'fail'
      journal.focus.push(focus)
      return {
        verdict,
        commands: ['npm test'],
        output: verdict === 'pass' ? 'ok' : `Expected 6 to equal 5 ${SECRET}`,
      }
    },
    quickCheck: async ({ focus }) => {
      const verdict = verdicts[Math.min(journal.focus.length, verdicts.length - 1)] ?? 'fail'
      journal.focus.push(focus)
      return {
        verdict,
        commands: ['npm test'],
        output: verdict === 'pass' ? 'ok' : `Expected 6 to equal 5 ${SECRET}`,
      }
    },
  }
  const bench = new SecureGitClient(git, 'run-deep', recorder)
  return { recorder, journal, git, sandbox, bench }
}

const outputs = (model: ScriptedDeepModel) =>
  model.seen
    .flat()
    .filter(ToolMessage.isInstance)
    .map((m) => String(m.content))

describe('Deep Agents repair', () => {
  it('uses the run owner’s synced Codex login for the hosted patch request', async (t) => {
    const f = fixture()
    const claims = Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')
    const token = `header.${claims}.signature`
    const account = 'synced-test-account'
    const requests: Headers[] = []
    const bodies: string[] = []
    t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
      requests.push(new Headers(init?.headers))
      bodies.push(typeof init?.body === 'string' ? init.body : '')
      return new Response(
        JSON.stringify({ error: { message: 'scripted stop', type: 'invalid_request_error' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const repair = createHealRepair(f.bench, f.sandbox, f.recorder, {
      settings: { provider: 'codex' },
      find: () => null,
      env: {
        ADAMANT_CODEX_ACCESS_TOKEN: token,
        ADAMANT_CODEX_ACCOUNT_ID: account,
        // Not this machine's ~/.codex: a model chosen in its config.toml replaced the default.
        CODEX_HOME: path.join(os.tmpdir(), 'adamant-test-no-codex-home'),
      },
    })
    await assert.rejects(repair.repair(input), /scripted stop/)
    assert.equal(requests.length, 1)
    assert.ok(
      requests[0]?.get('authorization') === `Bearer ${token}`,
      'uses the synced access token',
    )
    assert.ok(requests[0]?.get('chatgpt-account-id') === account, 'uses the synced account')
    const sent = JSON.parse(bodies[0] ?? '{}') as { model?: string }
    assert.equal(sent.model, 'gpt-6.2-sol')
  })

  it('keeps investigation, planning and failed-test feedback in one repair conversation', async () => {
    const f = fixture(['fail', 'pass'])
    const model = new ScriptedDeepModel([
      call('write_todos', {
        todos: [{ content: 'Inspect sum and its tests', status: 'in_progress' }],
      }),
      call('read_repo_file', { path: 'src/sum.ts', startLine: null, lineCount: null }),
      call('try_patch', { patch: BAD }),
      call('try_patch', { patch: GOOD }),
      finalRepair(GOOD),
    ])
    const repair = createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model })
    const result = await repair.repair(input)
    assert.equal(result.patch, GOOD)
    assert.deepEqual(f.journal.applied, [BAD, GOOD])
    // One before the agent starts, then one after each try.
    assert.equal(f.journal.resets, 3)
    assert.deepEqual(f.journal.focus, [['sum adds'], ['sum adds']])
    assert.ok(outputs(model).some((text) => text.includes('Expected 6 to equal 5')))
    assert.ok(
      outputs(model).some((text) => text.includes('return') || text.includes('export const sum')),
    )
    assert.ok(!outputs(model).some((text) => text.includes(SECRET)))
    assert.equal(f.recorder.sandboxes.length, 0, 'exploratory passes cannot satisfy the merge gate')
    assert.ok(
      f.recorder.tools.some((t) => t.tool === 'git_read_file' && t.args.runId === 'run-deep'),
    )
    assert.ok(f.recorder.audits.some((a) => a.eventType === 'run.plan_updated'))
    assert.equal(f.recorder.audits.find((a) => a.eventType === 'agent.run')?.payload.requests, 5)
  })

  it('reports a refused diff as refused, without applying it or running the sandbox', async () => {
    const f = fixture()
    const skipTheTest =
      "diff --git a/test/sum.test.ts b/test/sum.test.ts\n--- a/test/sum.test.ts\n+++ b/test/sum.test.ts\n@@ -3 +3 @@\n-it('adds', () => {\n+it.skip('adds', () => {\n"
    const model = new ScriptedDeepModel([
      call('try_patch', { patch: skipTheTest }),
      finalRepair(GOOD),
    ])

    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)

    assert.deepEqual(f.journal.applied, [])
    assert.deepEqual(f.journal.focus, [], 'the sandbox never ran')
    const refusal = outputs(model).find((text) => text.startsWith('Patch refused'))
    assert.match(String(refusal), /it skips or narrows the tests in test\/sum\.test\.ts/)
    // The diff lined up; telling the model to re-read the lines would send it the wrong way.
    assert.doesNotMatch(String(refusal), /match their lines/)
    assert.deepEqual(f.recorder.audits.find((a) => a.eventType === 'run.agent_tried')?.payload, {
      try: 1,
      verdict: 'refused',
    })
  })

  it('uses isolated scratch files without writing to the repository', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([
      call('write_file', {
        file_path: '/notes.txt',
        content: 'Hypothesis: subtraction instead of addition',
      }),
      call('read_file', { file_path: '/notes.txt' }),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)
    assert.ok(
      outputs(model).some((text) => text.includes('Hypothesis: subtraction')),
      JSON.stringify(outputs(model)),
    )
    assert.deepEqual(f.journal.applied, [])
    assert.deepEqual(f.journal.reads, [])
    const other = new ScriptedDeepModel([
      call('read_file', { file_path: '/notes.txt' }),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: other }).repair(input)
    assert.ok(!outputs(other).some((text) => text.includes('Hypothesis: subtraction')))
  })

  it('rejects shell, publication, path traversal and invalid tool arguments', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([
      call('execute', { command: 'echo unsafe' }),
      call('merge_pull_request', { prNumber: 1 }),
      call('read_repo_file', { path: '../../etc/passwd', startLine: null, lineCount: null }),
      call('read_repo_file', { path: 'src/sum.ts', startLine: 0, lineCount: 5000 }),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)
    assert.deepEqual(f.journal.reads, [])
    assert.deepEqual(f.journal.published, [])
    assert.ok(outputs(model).some((text) => /not allowed|not a valid tool/.test(text)))
    assert.ok(f.recorder.tools.some((t) => t.tool === 'deep_execute' && t.outcome === 'denied'))
  })

  it('caps sandbox trials and restores the base after an invalid diff', async () => {
    const f = fixture()
    f.git.applyPatch = async () => {
      throw new Error(`cannot apply ${SECRET}`)
    }
    const model = new ScriptedDeepModel([
      call('try_patch', { patch: BAD }),
      call('try_patch', { patch: GOOD }),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model, tries: 1 }).repair(
      input,
    )
    assert.equal(f.journal.resets, 2)
    assert.equal(f.journal.focus.length, 0)
    assert.ok(outputs(model).some((text) => text.includes('No sandbox tries left')))
    assert.ok(!outputs(model).some((text) => text.includes(SECRET)))
  })

  it('serializes parallel trials and waits for reset before reading the checkout', async () => {
    const f = fixture()
    let active = false
    f.git.applyPatch = async () => {
      assert.equal(active, false)
      active = true
    }
    f.git.resetToBase = async () => {
      active = false
      f.journal.resets++
    }
    f.git.readFile = async () => {
      assert.equal(active, false)
      return null
    }
    const trial1 = call('try_patch', { patch: BAD })
    const trial2 = call('try_patch', { patch: GOOD })
    const read = call('read_repo_file', { path: 'src/sum.ts', startLine: null, lineCount: null })
    const model = new ScriptedDeepModel([
      new AIMessage({
        content: '',
        tool_calls: [
          ...(trial1.tool_calls ?? []),
          ...(trial2.tool_calls ?? []),
          ...(read.tool_calls ?? []),
        ],
      }),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)
    assert.equal(f.journal.resets, 3)
    assert.equal(f.journal.focus.length, 2)
    assert.ok(!outputs(model).some((text) => text.includes('AssertionError')))
  })

  it('turns an exhausted model budget into a spent repair attempt', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([call('list_files', { under: null })])
    await assert.rejects(
      createDeepRepair(f.bench, f.sandbox, f.recorder, {
        chatModel: model,
        maxModelCalls: 2,
      }).repair(input),
      LlmTruncatedError,
    )
    assert.equal(model.seen.length, 2)
    assert.ok(f.recorder.audits.some((a) => a.eventType === 'agent.run'))
  })

  it('delegates only repository reads and shares the model budget', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([
      call('task', {
        subagent_type: 'general-purpose',
        description: 'Check the implementation of sum.',
      }),
      call('try_patch', { patch: BAD }),
      call('read_repo_file', { path: 'src/sum.ts', startLine: null, lineCount: null }),
      new AIMessage('sum subtracts at src/sum.ts:1'),
      finalRepair(GOOD),
    ])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)
    assert.deepEqual(f.journal.applied, [])
    assert.deepEqual(f.journal.reads, ['src/sum.ts'])
    assert.ok(f.recorder.tools.some((t) => t.tool === 'deep_try_patch' && t.outcome === 'denied'))
    assert.equal(f.recorder.audits.find((a) => a.eventType === 'agent.run')?.payload.requests, 5)
  })

  it('feeds outer validation failures into the next repair', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([finalRepair(GOOD)])
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair({
      ...input,
      previousAttempt: { attemptNumber: 1, patch: BAD, failure: `still fails ${SECRET}` },
    })
    const prompt = JSON.stringify(model.seen[0])
    assert.match(prompt, /Candidate 1 already failed/)
    assert.match(prompt, /still fails/)
    assert.ok(!prompt.includes(SECRET))
  })

  it('disables remote tracing even inside the model call', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([finalRepair(GOOD)])
    const generate = model._generate.bind(model)
    model._generate = async (messages) => {
      assert.equal(getCurrentRunTree().tracingEnabled, false)
      return generate(messages)
    }
    await createDeepRepair(f.bench, f.sandbox, f.recorder, { chatModel: model }).repair(input)
  })

  it('reuses the model client with a stable prompt cache key', async () => {
    assert.equal(
      await deepModel({ apiKey: 'test', model: 'gpt-6' }),
      await deepModel({ apiKey: 'test', model: 'gpt-6' }),
    )
    // An agent with other instructions gets its own client, so its prompt is not sent as the heal's.
    assert.notEqual(
      await deepModel({ apiKey: 'test', model: 'gpt-6' }),
      await deepModel({ apiKey: 'test', model: 'gpt-6', instructions: 'A workspace task.' }),
    )
  })
})

describe('Deep Agents publication gates', () => {
  const initial = {
    runId: 'run-deep',
    baseSha: 'abc',
    repository: { owner: 'acme', name: 'demo', installationId: '1', defaultBranch: 'main' },
  }
  it('requires an independent persisted sandbox pass before publication and checkpoints the result', async () => {
    const f = fixture()
    const model = new ScriptedDeepModel([call('try_patch', { patch: GOOD }), finalRepair(GOOD)])
    const checkpointer = new MemorySaver()
    const graph = compileDeepHealGraph(
      { ...f, runId: 'run-deep' },
      { chatModel: model, checkpointer },
    )
    const state = await graph.invoke(initial, { configurable: { thread_id: 'run-deep' } })
    assert.equal(state.status, 'completed')
    assert.equal(f.journal.focus.length, 2)
    assert.equal(f.recorder.sandboxes.length, 1)
    assert.deepEqual(f.journal.published, ['commit', 'push', 'pr', 'merge'])
    assert.ok(state.diagnostics?.includes('src/sum.ts'))
    assert.ok(checkpointer.storage['run-deep'])
  })

  it('tells a cd repair this is a deploy failure and that deploy config is off-limits', async () => {
    const textOf = (model: ScriptedDeepModel) =>
      model.seen
        .flat()
        .map((message) =>
          typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
        )
        .join('\n')

    const cd = fixture()
    const cdModel = new ScriptedDeepModel([finalRepair(GOOD)])
    await createDeepRepair(cd.bench, cd.sandbox, cd.recorder, { chatModel: cdModel }).repair({
      ...input,
      kind: 'cd',
    })
    const cdText = textOf(cdModel)
    assert.match(cdText, /deployment \(CD\) failure/)
    assert.match(cdText, /Dockerfile, docker-compose, vercel\.json, netlify\.toml, fly\.toml/)
    assert.match(cdText, /secrets are off-limits/)

    const fromOptions = fixture()
    const optionsModel = new ScriptedDeepModel([finalRepair(GOOD)])
    await createDeepRepair(fromOptions.bench, fromOptions.sandbox, fromOptions.recorder, {
      chatModel: optionsModel,
      kind: 'cd',
    }).repair(input)
    assert.match(textOf(optionsModel), /deployment \(CD\) failure/)

    const ci = fixture()
    const ciModel = new ScriptedDeepModel([finalRepair(GOOD)])
    await createDeepRepair(ci.bench, ci.sandbox, ci.recorder, { chatModel: ciModel }).repair(input)
    const ciText = textOf(ciModel)
    assert.match(ciText, /A CD failure is a failed deploy, release, or publish/)
    assert.match(ciText, /Dockerfile, docker-compose, vercel\.json, netlify\.toml, fly\.toml/)
    assert.match(ciText, /A CD fix is never merged on its own/)
    assert.doesNotMatch(ciText, /This is a deployment \(CD\) failure/)
  })

  it('never publishes based on an exploratory pass when final validation fails', async () => {
    const f = fixture(['pass', 'fail'])
    const model = new ScriptedDeepModel([call('try_patch', { patch: GOOD }), finalRepair(GOOD)])
    const graph = compileDeepHealGraph({ ...f, runId: 'run-deep' }, { chatModel: model })
    const state = await graph.invoke({ ...initial, maxAttempts: 1 })
    assert.equal(state.status, 'failed')
    assert.deepEqual(f.journal.published, [])
    assert.equal(f.recorder.sandboxes[0]?.verdict, 'fail')
  })
})
