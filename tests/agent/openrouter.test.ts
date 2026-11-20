import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { checkOpenRouterKey, openRouterModels } from '../../server/shared/openrouter.ts'
import { apiAdapter, cliInvocation } from '../../server/agent/providers/registry.ts'
import { findCli } from '../../server/agent/providers/cli.ts'
import { providerReach } from '../../server/agent/providers/reach.ts'
import {
  agentPromptWorkflow,
  agentTasksWorkflow,
  WorkflowInput,
} from '../../server/orchestrator/contract.ts'
import { redactText } from '../../server/shared/redact.ts'

describe('OpenRouter provider', () => {
  it('checks credentials without a paid model request and never echoes rejected response text', async () => {
    const key = 'sk-or-v1-fixture-only-123456789'
    const fetcher: typeof fetch = async (url, init) => {
      assert.equal(String(url), 'https://openrouter.ai/api/v1/key')
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + key)
      assert.equal(init?.redirect, 'error')
      return Response.json({ data: { usage: 4.5, limit: 10, limit_remaining: 5.5 } })
    }
    assert.equal((await checkOpenRouterKey(key, fetcher)).limit_remaining, 5.5)
    await assert.rejects(
      checkOpenRouterKey(key, async () => new Response(key, { status: 401 })),
      (error: unknown) =>
        error instanceof Error &&
        !error.message.includes(key) &&
        /did not accept/.test(error.message),
    )
    assert.ok(!redactText('Bearer ' + key).includes(key))
  })

  it('offers only tool-capable valid models and advertises reasoning only when supported', async () => {
    const models = await openRouterModels(undefined, async (url) => {
      assert.match(String(url), /supported_parameters=tools/)
      return Response.json({
        data: [
          { id: 'vendor/b', name: 'B', supported_parameters: ['tools'] },
          { id: 'vendor/a', name: 'A', supported_parameters: ['tools', 'reasoning'] },
          { id: 'vendor/no-tools', name: 'No tools', supported_parameters: [] },
          { id: '../invalid', name: 'Invalid', supported_parameters: ['tools'] },
        ],
      })
    })
    assert.deepEqual(
      models.map((model) => model.id),
      ['vendor/a', 'vendor/b'],
    )
    assert.deepEqual(models[0]?.efforts, ['low', 'medium', 'high'])
    assert.deepEqual(models[1]?.efforts, [])
    const unlimited = await checkOpenRouterKey('test', async () =>
      Response.json({ data: { usage: 0, limit: null, limit_remaining: null } }),
    )
    assert.equal(unlimited.limit, null)
  })

  it('uses its own endpoint, requires a chosen model and never searches for a CLI', () => {
    assert.equal(
      providerReach('openrouter', {}, () => {
        throw new Error('Must not find a CLI')
      }).transport,
      null,
    )
    assert.equal(
      findCli('openrouter', {}, () => {
        throw new Error('Must not search')
      }),
      null,
    )
    const adapter = apiAdapter('openrouter')
    assert.equal(
      adapter.endpoint(undefined, { OPENROUTER_API_KEY: 'fixture' }).baseURL,
      'https://openrouter.ai/api/v1',
    )
    assert.equal(adapter.modelId('vendor/model', {}), 'vendor/model')
    assert.throws(() => adapter.modelId('default', {}), /Choose an OpenRouter model/)
    assert.throws(
      () => cliInvocation('openrouter', {} as Parameters<typeof cliInvocation>[1]),
      /not a CLI/,
    )
  })

  it('keeps the chosen model and effort in every persisted task specification, including review', () => {
    const selection = {
      repositoryId: randomUUID(),
      idempotencyKey: 'model-choice',
      provider: 'openrouter' as const,
      model: 'vendor/chosen-model',
      effort: 'high' as const,
    }
    const prompt = agentPromptWorkflow({ ...selection, prompt: 'Inspect the repository' })
    assert.equal(WorkflowInput.parse(prompt).tasks[0]?.model, selection.model)
    const planned = agentTasksWorkflow({
      ...selection,
      access: 'supervised',
      tasks: [{ name: 'inspect', prompt: 'Inspect', dependsOn: [] }],
      review: true,
    })
    assert.equal(planned.tasks.length, 2)
    assert.ok(
      planned.tasks.every((task) => task.model === selection.model && task.effort === 'high'),
    )
    assert.ok(!JSON.stringify(planned).includes('API_KEY'))
  })
})
