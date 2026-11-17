import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  CURSOR_PERMISSIONS_FILE,
  CURSOR_SANDBOX_PERMISSIONS,
} from '../../server/agent/providers/adapters/cursor.ts'
import { type CliRunner } from '../../server/agent/providers/cli.ts'
import { runProviderCli } from '../../server/agent/providers/cli-run.ts'

const ok: CliRunner = async () => ({
  code: 0,
  stdout: '{"is_error":false,"result":"All done"}',
  stderr: '',
  timedOut: false,
})

async function inFolder<T>(run: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = await mkdtemp(path.join(tmpdir(), 'adamant-cli-run-'))
  try {
    return await run(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const base = (cwd: string, git: (args: readonly string[]) => Promise<string>) => ({
  provider: 'claude' as const,
  binary: '/bin/claude',
  cwd,
  prompt: 'Do the thing',
  base: 'abc123',
  env: {},
  timeoutMs: 1000,
  git,
  unrecognised: (message: string) => new Error(`odd: ${message}`),
})

describe('runProviderCli', () => {
  it('returns the CLI reply and the diff of what it changed against the base', async () => {
    const calls: string[][] = []
    const result = await inFolder((cwd) =>
      runProviderCli({
        ...base(cwd, async (args) => {
          calls.push([...args])
          return args[0] === 'diff' ? 'diff --git a/x b/x\n' : ''
        }),
        runner: ok,
      }),
    )
    assert.equal(result.text, 'All done')
    assert.equal(result.patch, 'diff --git a/x b/x\n')
    assert.deepEqual(calls[0], ['add', '-A'])
    assert.equal(calls[1]?.at(-1), 'abc123')
  })

  it('classifies a known provider error and hands an unknown one to the caller', async () => {
    const failing: CliRunner = async () => ({
      code: 1,
      stdout: '{"is_error":true,"result":"something nobody planned for"}',
      stderr: '',
      timedOut: false,
    })
    await inFolder(async (cwd) => {
      await assert.rejects(
        runProviderCli({ ...base(cwd, async () => ''), runner: failing }),
        /odd: something nobody planned for/,
      )
    })
  })

  it("puts Cursor's permissions file in the checkout while it runs, and takes it out after", async () => {
    let seen = ''
    const runner: CliRunner = async ({ cwd }) => {
      seen = await readFile(path.join(cwd, CURSOR_PERMISSIONS_FILE), 'utf8')
      return { code: 0, stdout: '{"result":"ok"}', stderr: '', timedOut: false }
    }
    await inFolder(async (cwd) => {
      await runProviderCli({
        ...base(cwd, async () => ''),
        provider: 'cursor',
        binary: '/bin/cursor-agent',
        env: { CURSOR_API_KEY: 'crsr_test' },
        runner,
      })
      assert.ok(seen.length > 0)
      await assert.rejects(access(path.join(cwd, CURSOR_PERMISSIONS_FILE)))
    })
  })

  it('allows sandboxed shell for a workspace turn and removes that file afterwards', async () => {
    let seen = ''
    let forced = false
    const runner: CliRunner = async ({ cwd, args }) => {
      seen = await readFile(path.join(cwd, CURSOR_PERMISSIONS_FILE), 'utf8')
      forced = args.includes('--force') && args.includes('--sandbox')
      return { code: 0, stdout: '{"result":"ok"}', stderr: '', timedOut: false }
    }
    await inFolder(async (cwd) => {
      await runProviderCli({
        ...base(cwd, async () => ''),
        provider: 'cursor',
        binary: '/bin/cursor-agent',
        env: { CURSOR_API_KEY: 'crsr_test' },
        commandTools: true,
        runner,
      })
      assert.equal(seen, CURSOR_SANDBOX_PERMISSIONS)
      assert.equal(forced, true)
      await assert.rejects(access(path.join(cwd, CURSOR_PERMISSIONS_FILE)))
    })
  })
})

describe('the usage ledger', () => {
  const result = JSON.stringify({
    type: 'result',
    subtype: 'success',
    result: 'ok',
    usage: { inputTokens: 900, outputTokens: 20, cacheReadTokens: 300, reasoningTokens: 5 },
  })
  const streaming: CliRunner = async ({ onLine }) => {
    onLine?.('{"type":"system","subtype":"init","session_id":"s1"}')
    onLine?.(result)
    return { code: 0, stdout: result, stderr: '', timedOut: false }
  }

  it('records what a Cursor run reported spending, by model', async () => {
    await inFolder(async (cwd) => {
      const ledger = path.join(cwd, '..', `${path.basename(cwd)}.jsonl`)
      try {
        await runProviderCli({
          ...base(cwd, async () => ''),
          provider: 'cursor',
          binary: '/bin/cursor-agent',
          model: 'gpt-5',
          env: { CURSOR_API_KEY: 'crsr_test', ADAMANT_USAGE_LEDGER: ledger },
          runner: streaming,
        })
        const [entry, ...rest] = (await readFile(ledger, 'utf8')).trim().split('\n')
        assert.equal(rest.length, 0)
        const parsed = JSON.parse(entry ?? '{}')
        assert.equal(parsed.provider, 'cursor')
        assert.equal(parsed.model, 'gpt-5')
        assert.equal(parsed.inputTokens, 900)
        assert.equal(parsed.outputTokens, 25)
        assert.equal(parsed.cacheReadTokens, 300)
        assert.ok(!JSON.stringify(parsed).includes('crsr_test'))
      } finally {
        await rm(ledger, { force: true })
      }
    })
  })

  it('writes nothing without a ledger path', async () => {
    await inFolder(async (cwd) => {
      const result = await runProviderCli({
        ...base(cwd, async () => ''),
        provider: 'cursor',
        binary: '/bin/cursor-agent',
        env: { CURSOR_API_KEY: 'crsr_test' },
        runner: streaming,
      })
      assert.equal(result.text, 'ok')
    })
  })
})
