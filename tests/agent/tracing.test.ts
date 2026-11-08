import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, it } from 'node:test'
import { awaitAllCallbacks } from '@langchain/core/callbacks/promises'
import { overrideFetchImplementation } from 'langsmith'
import { compileDeepHealGraph } from '../../server/agent/deep.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { ScriptedDeepModel, finalRepair } from '../helpers/deep-model.ts'

const PATCH =
  'diff --git a/src/sum.ts b/src/sum.ts\n--- a/src/sum.ts\n+++ b/src/sum.ts\n@@ -1 +1 @@\n-a\n+b\n'

describe('remote tracing', () => {
  it('sends nothing to LangSmith even when the environment turns tracing on', async () => {
    process.env.LANGSMITH_TRACING = 'true'
    process.env.LANGCHAIN_TRACING_V2 = 'true'
    process.env.LANGSMITH_API_KEY = 'lsv2_test'
    process.env.LANGSMITH_ENDPOINT = 'https://langsmith.test'
    const requests: string[] = []
    overrideFetchImplementation(async (input: unknown) => {
      requests.push(String(input))
      return new Response('{}', { status: 200 })
    })

    const noop = async () => {}
    const graph = compileDeepHealGraph(
      {
        runId: 'run-trace',
        git: {
          fetch: noop,
          checkout: noop,
          applyPatch: noop,
          commit: noop,
          resetToBase: noop,
          push: async () => 'ab12'.repeat(10),
          openPr: async () => ({ number: 1, url: 'https://example.com/pr/1' }),
          mergePr: noop,
          getFailureLogs: async () => 'customer-secret-log at src/sum.ts:1',
          readFile: async () => null,
          listFiles: async () => [],
          search: async () => '',
        },
        sandbox: {
          runValidation: async () => ({ verdict: 'pass', commands: ['npm test'], output: 'ok' }),
        },
        recorder: createMemoryRecorder(),
      },
      { chatModel: new ScriptedDeepModel([finalRepair(PATCH)]) },
    )

    const finalState = await graph.invoke({
      runId: 'run-trace',
      baseSha: 'abc',
      repository: { owner: 'acme', name: 'demo', installationId: '1', defaultBranch: 'main' },
    })
    await awaitAllCallbacks()
    // LangSmith's client sends in batches on a timer.
    await delay(1_500)

    assert.equal(finalState.status, 'completed')
    assert.deepEqual(requests, [])
  })
})
