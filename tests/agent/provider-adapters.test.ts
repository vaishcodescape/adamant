import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PROVIDER_BINARIES, PROVIDER_IDS } from '@adamant/contract'
import { readCliEvents } from '../../server/agent/providers/cli-events.ts'
import { PROVIDER_ADAPTERS } from '../../server/agent/providers/registry.ts'

const noCli = async () => {
  throw new Error('no CLI should run')
}

// Every adapter, whichever provider: what the harnesses rely on without knowing which one it is.
describe('provider adapters', () => {
  for (const id of PROVIDER_IDS) {
    const adapter = PROVIDER_ADAPTERS[id]

    it(`${id}: is registered under its own id`, () => {
      assert.equal(adapter.id, id)
    })

    it(`${id}: runs a heal turn headless, streaming, with the prompt and no unsandboxed shell`, () => {
      if (id === 'openrouter') {
        assert.throws(
          () => adapter.cli.invocation({ prompt: 'fix it', lastMessageFile: '/tmp/m' }),
          /not a CLI/,
        )
        return
      }
      const turn = adapter.cli.invocation({ prompt: 'fix it', lastMessageFile: '/tmp/m' })
      assert.ok(turn.stdin === 'fix it' || turn.args.at(-1) === 'fix it')
      const args = turn.args.join(' ')
      assert.match(args, /stream-json|--json/)
      assert.doesNotMatch(args, /dangerously|--yolo|--force|bypass/)
    })

    it(`${id}: says how to sign in, with its own command or the key it needs`, () => {
      const required = adapter.cli.requiredEnv
      assert.ok(adapter.cli.signIn.includes(required ?? PROVIDER_BINARIES[id]))
      assert.ok(adapter.cliAccess.missing.length > 0)
    })

    it(`${id}: ignores events it does not know instead of failing`, () => {
      const read = readCliEvents(adapter.cli.readEvent, '/work')
      for (const line of ['', 'plain text', '[1,2]', '{"type":"something.new"}', '{"item":null}'])
        assert.deepEqual(read(line), [])
    })

    it(`${id}: lists its models without a CLI or credentials, and never throws`, async () => {
      const models = await adapter.models({
        env: { HOME: '/nonexistent', CODEX_HOME: '/nonexistent/codex' },
        binary: null,
        runner: noCli,
      })
      assert.ok(Array.isArray(models))
    })
  }

  it("codex: reads a turn's tokens from turn.completed, as `codex exec --json` prints it", () => {
    // Captured from codex-cli 0.167.
    const event = JSON.parse(
      '{"type":"turn.completed","usage":{"input_tokens":19222,"cached_input_tokens":3000,"cache_write_input_tokens":7,"output_tokens":5,"reasoning_output_tokens":2}}',
    ) as Record<string, unknown>
    assert.deepEqual(PROVIDER_ADAPTERS.codex.cli.readUsage?.(event), {
      inputTokens: 19222,
      outputTokens: 7,
      cacheReadTokens: 3000,
      cacheWriteTokens: 7,
    })
    assert.equal(PROVIDER_ADAPTERS.codex.cli.readUsage?.({ type: 'turn.started' }), null)
  })

  it("claude: reads the session's tokens from the closing result event", () => {
    const event = {
      type: 'result',
      usage: {
        input_tokens: 12,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 300,
        output_tokens: 45,
      },
    }
    assert.deepEqual(PROVIDER_ADAPTERS.claude.cli.readUsage?.(event), {
      inputTokens: 12,
      outputTokens: 45,
      cacheReadTokens: 900,
      cacheWriteTokens: 300,
    })
    assert.equal(PROVIDER_ADAPTERS.claude.cli.readUsage?.({ type: 'assistant' }), null)
  })
})
