import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { HealModelSettingsSchema } from '@adamant/contract'
import { deepModel } from '../../server/agent/deep.ts'
import { readHealCatalog } from '../../server/agent/heal-models.ts'

const jwt = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.test`

describe('heal model configuration', () => {
  it('rejects command-shaped IDs, unrecognized settings and unsupported effort values', () => {
    for (const value of [
      { model: '--help' },
      { model: 'model; cat file' },
      { effort: 'unbounded' },
      { apiKey: 'secret' },
      { provider: 'gemini' },
      { onLimit: 'retry' },
      { fallbacks: [{ model: 'no-provider' }] },
      { fallbacks: [{ provider: 'claude', apiKey: 'secret' }] },
      { fallbacks: Array.from({ length: 4 }, () => ({ provider: 'claude' })) },
    ])
      assert.equal(HealModelSettingsSchema.safeParse(value).success, false)
    for (const provider of ['claude', 'codex', 'cursor'])
      assert.equal(HealModelSettingsSchema.safeParse({ provider }).success, true)
    assert.equal(
      HealModelSettingsSchema.safeParse({
        provider: 'claude',
        fallbacks: [{ provider: 'cursor', model: 'gpt-5' }, { provider: 'codex' }],
        onLimit: 'fallback',
      }).success,
      true,
    )
    assert.deepEqual(HealModelSettingsSchema.parse({ model: '  model-1  ', effort: 'high' }), {
      model: 'model-1',
      effort: 'high',
    })
  })
  it('reads bounded catalogue metadata and hides models the CLI does not list', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'adamant-models-'))
    try {
      await writeFile(
        path.join(home, 'models_cache.json'),
        JSON.stringify({
          models: [
            {
              slug: 'available-model',
              display_name: 'Available',
              visibility: 'list',
              supported_reasoning_levels: [{ effort: 'high' }, { effort: 'unknown' }],
            },
            {
              slug: 'hidden-model',
              display_name: 'Hidden',
              visibility: 'hide',
              supported_reasoning_levels: [],
            },
          ],
        }),
      )
      const [codex, claude, cursor] = await readHealCatalog(
        {
          CODEX_HOME: home,
          OPENAI_MODEL: 'configured-model',
          OPENAI_API_KEY: 'sk-test',
        },
        { find: () => null },
      )
      assert.deepEqual(codex, {
        provider: 'codex',
        available: true,
        transport: 'api',
        via: 'OPENAI_API_KEY',
        models: [
          {
            id: 'configured-model',
            label: 'configured-model',
            efforts: ['low', 'medium', 'high', 'xhigh'],
          },
          { id: 'available-model', label: 'Available', efforts: ['high'] },
        ],
      })
      assert.equal(claude?.provider, 'claude')
      assert.equal(claude?.available, false)
      assert.match(claude?.reason ?? '', /Claude Code/)
      assert.equal(cursor?.provider, 'cursor')
      assert.equal(cursor?.available, false)
      assert.match(cursor?.reason ?? '', /cursor-agent/)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
  it('offers each provider only when the worker has a credential for it', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'adamant-models-empty-'))
    try {
      const [codex, claude] = await readHealCatalog(
        { CODEX_HOME: home, ANTHROPIC_API_KEY: 'sk-ant-test' },
        { find: () => null },
      )
      assert.equal(codex?.available, false)
      assert.match(codex?.reason ?? '', /Codex CLI|OPENAI_API_KEY/)
      assert.equal(claude?.available, true)
      assert.equal(claude?.transport, 'api')
      assert.equal(claude?.reason, undefined)
      assert.deepEqual(
        claude?.models.map((model) => model.id),
        ['claude-opus-5-5', 'claude-fable-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
      )
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
  it('sends subscription requests without persistence and keeps model/effort choices separate in the client cache', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'adamant-model-call-'))
    const previousHome = process.env.CODEX_HOME
    const previousFetch = globalThis.fetch
    const requests: Record<string, unknown>[] = []
    try {
      await writeFile(
        path.join(home, 'auth.json'),
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: { access_token: jwt, account_id: 'test-account' },
        }),
      )
      process.env.CODEX_HOME = home
      globalThis.fetch = async (_input, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response(
          JSON.stringify({ error: { message: 'scripted stop', type: 'invalid_request_error' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      for (const effort of ['high', 'low'] as const)
        await assert.rejects(
          deepModel({ model: 'gpt-6-test-choice', effort }).then((model) =>
            model.invoke('Connection check'),
          ),
          /scripted stop/,
        )
      assert.equal(requests.length, 2)
      for (const request of requests) {
        assert.equal(request.store, false)
        assert.equal(request.stream, true)
        assert.equal(request.model, 'gpt-6-test-choice')
        assert.equal(typeof request.instructions, 'string')
      }
      assert.deepEqual(
        requests.map((request) => request.reasoning),
        [{ effort: 'high' }, { effort: 'low' }],
      )
    } finally {
      globalThis.fetch = previousFetch
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
      await rm(home, { recursive: true, force: true })
    }
  })
  it('fails a Claude heal closed without an API key and never borrows the Claude Code login', async () => {
    const previous = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    try {
      await assert.rejects(
        deepModel({ provider: 'claude', model: 'claude-opus-5-5' }),
        /ANTHROPIC_API_KEY/,
      )
    } finally {
      if (previous !== undefined) process.env.ANTHROPIC_API_KEY = previous
    }
  })
  it('asks Claude for adaptive thinking at the chosen effort, streamed', async () => {
    const previousKey = process.env.ANTHROPIC_API_KEY
    const previousFetch = globalThis.fetch
    const requests: Record<string, unknown>[] = []
    try {
      process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
      globalThis.fetch = async (_input, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'scripted stop' },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      await assert.rejects(
        deepModel({ provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }).then((model) =>
          model.invoke('Connection check'),
        ),
        /scripted stop/,
      )
      assert.equal(requests.length, 1)
      const [request] = requests
      assert.equal(request?.model, 'claude-sonnet-5-5')
      assert.equal(request?.stream, true)
      assert.deepEqual(request?.thinking, { type: 'adaptive' })
      assert.deepEqual(request?.output_config, { effort: 'low' })
      await assert.rejects(deepModel({ provider: 'claude', model: 'gpt-6' }), /not a Claude model/)
    } finally {
      globalThis.fetch = previousFetch
      if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = previousKey
    }
  })
})
