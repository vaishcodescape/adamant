import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { healChoices } from '@adamant/contract'
import { createHealRepair } from '../../server/agent/deep.ts'
import { type Workbench } from '../../server/agent/repair-tools.ts'
import { LlmTruncatedError, type RepairProvider } from '../../server/agent/deps.ts'
import { readHealCatalog } from '../../server/agent/heal-models.ts'
import { parseCursorModels } from '../../server/agent/providers/adapters/cursor.ts'
import { type CliRunner } from '../../server/agent/providers/cli.ts'
import {
  CONTROL_ENV,
  CONTROL_TOKEN_ENV,
  controlServers,
} from '../../server/agent/providers/control-env.ts'
import {
  cliEnvironment,
  cliInvocation,
  PROVIDER_ADAPTERS,
  readCliReply,
} from '../../server/agent/providers/registry.ts'
import { createCliRepair, splitReply } from '../../server/agent/providers/cli-repair.ts'
import {
  classifyProviderError,
  createMemoryLimitStore,
  parseDurationMs,
  parseResetFromText,
  ProviderLimitError,
  ProvidersLimitedError,
  ProviderUnavailableError,
} from '../../server/agent/providers/limits.ts'
import { createRoutedRepair } from '../../server/agent/providers/routing.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import { RoutedAgentHarness } from '../../server/orchestrator/cli-harness.ts'
import { type TaskContext } from '../../server/orchestrator/contract.ts'
import { defaultTaskHarnesses } from '../../server/orchestrator/harnesses.ts'

const NOW = new Date('2026-11-12T10:00:00.000Z')
const failure = {
  firstError: 'TypeError: x is undefined',
  location: 'src/app.ts:10',
  failingTests: ['app works'],
  excerpt: 'boom',
}
const request = { failure, sources: [], previousAttempt: null }
const repaired = { diagnosis: 'd', plan: 'p', patch: 'diff --git a/x b/x\n' }

function httpError(status: number, headers: Record<string, string>, body?: unknown) {
  return Object.assign(new Error(`${String(status)} request failed`), {
    status,
    headers: new Headers(headers),
    ...(body === undefined ? {} : { error: body }),
  })
}

describe('provider limits: reading what a provider said', () => {
  it('reads a 429 with Retry-After as a limit that resets then', () => {
    const limit = classifyProviderError('codex', httpError(429, { 'retry-after': '120' }), NOW)
    assert.ok(limit instanceof ProviderLimitError)
    assert.equal(limit.resetsAt?.toISOString(), '2026-11-12T10:02:00.000Z')
    assert.equal(limit.quota, false)
  })

  it('takes the latest reset an API names, from its headers or its body', () => {
    const anthropic = classifyProviderError(
      'claude',
      httpError(429, { 'anthropic-ratelimit-unified-reset': '2026-11-12T15:00:00Z' }),
      NOW,
    )
    assert.equal(
      anthropic instanceof ProviderLimitError && anthropic.resetsAt?.toISOString(),
      '2026-11-12T15:00:00.000Z',
    )
    const codex = classifyProviderError(
      'codex',
      httpError(429, {}, { type: 'usage_limit_reached', resets_in_seconds: 3600 }),
      NOW,
    )
    assert.equal(
      codex instanceof ProviderLimitError && codex.resetsAt?.toISOString(),
      '2026-11-12T11:00:00.000Z',
    )
    assert.equal(parseDurationMs('6m30s'), 390_000)
  })

  it('tells an account out of credit from a limit that a wait lifts', () => {
    const quota = classifyProviderError(
      'codex',
      Object.assign(httpError(429, {}), { code: 'insufficient_quota' }),
      NOW,
    )
    assert.ok(quota instanceof ProviderLimitError)
    assert.equal(quota.quota, true)
  })

  it('reads the limits the CLIs print, with the reset they name', () => {
    const epoch = parseResetFromText('Claude AI usage limit reached|1794484800', NOW)
    assert.equal(epoch?.getTime(), 1_794_484_800_000)
    const relative = parseResetFromText(
      "You've hit your usage limit. Try again in 2 hours 5 minutes.",
      NOW,
    )
    assert.equal(relative?.getTime(), NOW.getTime() + 2 * 3_600_000 + 5 * 60_000)
    const clock = parseResetFromText('5-hour limit reached ∙ resets 3pm', NOW)
    assert.equal(clock?.getHours(), 15)
    assert.ok(clock !== null && clock > NOW)
    assert.equal(parseResetFromText('nothing to see', NOW), null)
    const fromCli = classifyProviderError('cursor', new Error("You've hit your usage limit"), NOW)
    assert.ok(fromCli instanceof ProviderLimitError)
    assert.equal(fromCli.resetsAt, null)
  })

  it('reads a missing login as unavailable and leaves every other failure alone', () => {
    assert.ok(
      classifyProviderError('codex', httpError(401, {}), NOW) instanceof ProviderUnavailableError,
    )
    assert.ok(
      classifyProviderError(
        'claude',
        new Error('Invalid API key · Please run /login'),
        NOW,
      ) instanceof ProviderUnavailableError,
    )
    assert.equal(classifyProviderError('codex', new Error('The diff did not apply'), NOW), null)
    const rejected = classifyProviderError(
      'codex',
      new Error("400 The 'gpt-6' model is not supported when using Codex with a ChatGPT account."),
      NOW,
    )
    assert.ok(rejected instanceof ProviderUnavailableError)
  })
})

describe('provider limits: output that only mentions numbers and words', () => {
  it('does not read a failing test log as a limit or a sign-out', () => {
    for (const log of [
      'AssertionError: expected 429 to equal 200 at src/api.test.ts:12',
      'expected status 401, received 403 in auth.test.ts',
      'quota calculation is wrong: 3 !== 4; authenticated user missing',
    ]) {
      assert.equal(classifyProviderError('codex', new Error(log)), null)
    }
  })

  it('still reads what the providers actually say', () => {
    assert.ok(classifyProviderError('codex', new Error('You have hit your usage limit.')))
    assert.ok(classifyProviderError('claude', new Error('Invalid API key · Please run /login')))
    assert.ok(classifyProviderError('codex', new Error('You exceeded your current quota.')))
  })
})

describe('provider routing', () => {
  const stub = (result: () => Promise<typeof repaired>): RepairProvider => ({ repair: result })
  const limited = (provider: 'codex' | 'claude' | 'cursor', resets: Date | null) => () =>
    Promise.reject(new ProviderLimitError(provider, 'limit reached', { resetsAt: resets }))

  it('falls back to the next choice at a limit and remembers the limit for every heal', async () => {
    const limits = createMemoryLimitStore()
    const recorder = createMemoryRecorder()
    const resets = new Date(NOW.getTime() + 3_600_000)
    const route = createRoutedRepair({
      candidates: [
        { choice: { provider: 'claude' }, create: () => stub(limited('claude', resets)) },
        {
          choice: { provider: 'cursor', model: 'gpt-5' },
          create: () => stub(async () => repaired),
        },
      ],
      onLimit: 'fallback',
      limits,
      recorder,
      now: () => NOW,
    })
    assert.deepEqual(await route.repair(request), repaired)
    assert.equal((await limits.active(NOW)).get('claude')?.toISOString(), resets.toISOString())
    assert.deepEqual(
      recorder.audits.map((audit) => audit.eventType),
      ['run.provider_limited', 'run.provider_switched'],
    )
    assert.deepEqual(recorder.audits[1]?.payload, { from: 'claude', to: 'cursor', model: 'gpt-5' })
  })

  it('skips a provider already known to be limited without asking it', async () => {
    const limits = createMemoryLimitStore()
    await limits.record('codex', new Date(NOW.getTime() + 60_000), 'limited')
    let asked = false
    const route = createRoutedRepair({
      candidates: [
        {
          choice: { provider: 'codex' },
          create: () => stub(async () => ((asked = true), repaired)),
        },
        { choice: { provider: 'claude' }, create: () => stub(async () => repaired) },
      ],
      onLimit: 'fallback',
      limits,
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    assert.deepEqual(await route.repair(request), repaired)
    assert.equal(asked, false)
  })

  it('waits for the earliest reset when every choice is limited, instead of failing', async () => {
    const soon = new Date(NOW.getTime() + 600_000)
    const later = new Date(NOW.getTime() + 7_200_000)
    const route = createRoutedRepair({
      candidates: [
        { choice: { provider: 'claude' }, create: () => stub(limited('claude', later)) },
        { choice: { provider: 'codex' }, create: () => stub(limited('codex', soon)) },
      ],
      onLimit: 'fallback',
      limits: createMemoryLimitStore(),
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    await assert.rejects(route.repair(request), (error: unknown) => {
      assert.ok(error instanceof ProvidersLimitedError)
      assert.equal(error.provider, 'codex')
      assert.equal(error.resumeAt.toISOString(), soon.toISOString())
      return true
    })
  })

  it('keeps to its own provider under wait, even with fallbacks configured', async () => {
    let fallbackAsked = false
    const route = createRoutedRepair({
      candidates: [
        { choice: { provider: 'claude' }, create: () => stub(limited('claude', null)) },
        {
          choice: { provider: 'codex' },
          create: () => stub(async () => ((fallbackAsked = true), repaired)),
        },
      ],
      onLimit: 'wait',
      limits: createMemoryLimitStore(),
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    await assert.rejects(route.repair(request), (error: unknown) => {
      // No reset named: the default cooldown stands in for one.
      assert.ok(error instanceof ProvidersLimitedError)
      assert.equal(error.resumeAt.getTime(), NOW.getTime() + 30 * 60_000)
      return true
    })
    assert.equal(fallbackAsked, false)
  })

  it('moves past a provider that cannot run, and fails with every reason when none can', async () => {
    const route = createRoutedRepair({
      candidates: [
        {
          choice: { provider: 'cursor' },
          create: () => {
            throw new ProviderUnavailableError('cursor', 'Install the Cursor CLI.')
          },
        },
        {
          choice: { provider: 'codex' },
          create: () => stub(() => Promise.reject(httpError(401, {}))),
        },
      ],
      onLimit: 'fallback',
      limits: createMemoryLimitStore(),
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    await assert.rejects(route.repair(request), (error: unknown) => {
      assert.ok(!(error instanceof ProvidersLimitedError))
      assert.match(String(error), /Install the Cursor CLI\. Codex is not signed in/)
      return true
    })
  })

  it('does not wait on an account out of credit, and rethrows the work’s own failures', async () => {
    const quota = createRoutedRepair({
      candidates: [
        {
          choice: { provider: 'codex' },
          create: () =>
            stub(() =>
              Promise.reject(new ProviderLimitError('codex', 'no credit', { quota: true })),
            ),
        },
      ],
      onLimit: 'fallback',
      limits: createMemoryLimitStore(),
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    await assert.rejects(
      quota.repair(request),
      (error: unknown) => !(error instanceof ProvidersLimitedError),
    )
    const own = createRoutedRepair({
      candidates: [
        {
          choice: { provider: 'codex' },
          create: () => stub(() => Promise.reject(new LlmTruncatedError('cut off'))),
        },
      ],
      onLimit: 'fallback',
      limits: createMemoryLimitStore(),
      recorder: createMemoryRecorder(),
      now: () => NOW,
    })
    await assert.rejects(own.repair(request), LlmTruncatedError)
  })

  it('orders a heal’s choices and picks the first runnable provider when none was chosen', () => {
    assert.deepEqual(
      healChoices(
        { fallbacks: [{ provider: 'claude' }, { provider: 'claude' }] },
        (p) => p !== 'codex',
      ),
      [{ provider: 'claude' }],
    )
    assert.deepEqual(
      healChoices({ provider: 'cursor', model: 'auto', fallbacks: [{ provider: 'codex' }] }),
      [{ provider: 'cursor' }, { provider: 'codex' }],
    )
  })

  it('tries Codex and Cursor when the saved Claude Code CLI cannot run', async () => {
    const bench: Workbench = {
      listFiles: async () => [],
      search: async () => '',
      readFile: async () => null,
      applyPatch: async () => {},
      resetToBase: async () => {},
    }
    const repair = createHealRepair(
      bench,
      { runValidation: async () => ({ verdict: 'pass', commands: [], output: '' }) },
      createMemoryRecorder(),
      {
        settings: { provider: 'claude' },
        // A real Codex login on this machine must not count as the worker being configured.
        env: { CODEX_HOME: '/nonexistent/adamant-codex', HOME: '/nonexistent/adamant-home' },
        find: () => null,
        workspacePath: '/tmp/adamant-no-cli',
      },
    )
    await assert.rejects(repair.repair(request), (error: Error) => {
      assert.match(error.message, /Install Claude Code/)
      assert.match(error.message, /Codex CLI/)
      assert.match(error.message, /Cursor CLI/)
      return true
    })
  })
})

describe('provider CLIs', () => {
  it('runs each CLI headless with no shell outside a sandbox', () => {
    const claude = cliInvocation('claude', {
      prompt: 'fix',
      model: 'opus',
      lastMessageFile: '/tmp/m',
    })
    assert.equal(claude.stdin, 'fix')
    assert.ok(claude.args.includes('-p'))
    const denied = claude.args.slice(claude.args.indexOf('--disallowedTools'))
    assert.ok(denied.includes('Bash'))
    assert.ok(
      !claude.args
        .slice(claude.args.indexOf('--allowedTools'), claude.args.indexOf('--disallowedTools'))
        .includes('Bash'),
    )
    assert.deepEqual(
      claude.args.slice(claude.args.indexOf('--model'), claude.args.indexOf('--model') + 2),
      ['--model', 'opus'],
    )
    assert.ok(claude.args.join(' ').includes('--permission-prompts none'))
    assert.ok(!claude.args.includes('--max-turns'))
    assert.ok(
      cliInvocation('claude', { prompt: 'p', effort: 'xhigh', lastMessageFile: '/m' })
        .args.join(' ')
        .includes('--effort xhigh'),
    )

    const cursor = cliInvocation('cursor', {
      prompt: 'fix',
      model: 'gpt-5',
      lastMessageFile: '/tmp/m',
    })
    assert.ok(!cursor.args.includes('--force') && !cursor.args.includes('-f'))
    assert.ok(cursor.args.includes('--trust'))
    assert.ok(cursor.args.join(' ').includes('--sandbox enabled'))
    assert.equal(cursor.args.at(-1), 'fix')

    const codex = cliInvocation('codex', {
      prompt: 'fix',
      effort: 'high',
      lastMessageFile: '/tmp/m',
    })
    assert.equal(codex.args[0], 'exec')
    assert.ok(codex.args.join(' ').includes('-c sandbox_mode="workspace-write"'))
    assert.ok(codex.args.includes('--json'))
    assert.ok(!codex.args.includes('sandbox_workspace_write.network_access=true'))
    assert.ok(codex.args.includes('model_reasoning_effort="high"'))
    assert.equal(codex.args.at(-1), '-')
    assert.equal(codex.stdin, 'fix')
  })

  it('lets a workspace turn start sandboxed tools and still refuses a shell on a heal', () => {
    const heal = cliInvocation('claude', { prompt: 'fix', lastMessageFile: '/tmp/m' })
    const denied = heal.args.slice(heal.args.indexOf('--disallowedTools'))
    assert.ok(denied.includes('Bash'))
    assert.ok(!heal.args.includes('--settings'))

    const workspace = cliInvocation('claude', {
      prompt: 'fix',
      lastMessageFile: '/tmp/m',
      commandTools: true,
    })
    const allowed = workspace.args.slice(
      workspace.args.indexOf('--allowedTools'),
      workspace.args.indexOf('--disallowedTools'),
    )
    const stillDenied = workspace.args.slice(workspace.args.indexOf('--disallowedTools'))
    assert.ok(allowed.includes('Bash'))
    assert.ok(!stillDenied.includes('Bash'))
    assert.ok(stillDenied.includes('WebFetch'))
    assert.ok(workspace.args.join(' ').includes('--permission-prompts none'))
    const settings = workspace.args[workspace.args.indexOf('--settings') + 1] ?? ''
    assert.match(settings, /"enabled":true/)
    assert.match(settings, /"autoAllowBashIfSandboxed":true/)
    assert.match(settings, /"allowedDomains":\[\]/)

    const cursor = cliInvocation('cursor', {
      prompt: 'fix',
      lastMessageFile: '/tmp/m',
      commandTools: true,
    })
    assert.ok(cursor.args.join(' ').includes('--sandbox enabled'))
    assert.ok(cursor.args.includes('--force'))
    assert.equal(
      PROVIDER_ADAPTERS.cursor.cli
        .checkoutFiles?.({ commandTools: true })[0]
        ?.content.includes('Shell(*)'),
      true,
    )
    assert.equal(
      PROVIDER_ADAPTERS.cursor.cli
        .checkoutFiles?.({ commandTools: false })[0]
        ?.content.includes('"deny"'),
      true,
    )
  })

  it('gives a full-access turn every tool and the app server, without putting the token in the arguments', () => {
    const servers = [
      { name: 'adamant', url: 'http://127.0.0.1:9/mcp', tokenEnv: 'ADAMANT_MCP_TOKEN' },
    ]
    const claude = cliInvocation('claude', {
      prompt: 'p',
      lastMessageFile: '/m',
      fullAccess: true,
      mcpServers: servers,
    })
    assert.ok(claude.args.includes('--dangerously-skip-permissions'))
    assert.ok(claude.args.includes('--strict-mcp-config'))
    assert.ok(!claude.args.includes('--settings'))
    assert.ok(!claude.args.includes('--allowedTools'))
    const claudeArgs = claude.args.join('\n')
    assert.ok(claudeArgs.includes('http://127.0.0.1:9/mcp'))
    assert.ok(claudeArgs.includes('${ADAMANT_MCP_TOKEN}'))

    const reading = cliInvocation('claude', {
      prompt: 'p',
      lastMessageFile: '/m',
      mcpServers: servers,
    })
    assert.ok(reading.args.includes('mcp__adamant'))
    assert.ok(reading.args.slice(reading.args.indexOf('--disallowedTools')).includes('Bash'))
    assert.ok(!reading.args.includes('--dangerously-skip-permissions'))

    const codex = cliInvocation('codex', {
      prompt: 'p',
      lastMessageFile: '/m',
      fullAccess: true,
      mcpServers: servers,
    })
    const codexArgs = codex.args.join('\n')
    assert.ok(codexArgs.includes('sandbox_mode="danger-full-access"'))
    assert.ok(codexArgs.includes('approval_policy="never"'))
    assert.ok(codexArgs.includes('bearer_token_env_var="ADAMANT_MCP_TOKEN"'))
    assert.ok(!codexArgs.includes('sandbox_mode="workspace-write"'))

    const cursor = cliInvocation('cursor', {
      prompt: 'p',
      lastMessageFile: '/m',
      fullAccess: true,
      mcpServers: servers,
    })
    assert.equal(cursor.args[cursor.args.indexOf('--sandbox') + 1], 'disabled')
    assert.ok(cursor.args.includes('--force'))
    assert.ok(cursor.args.includes('--approve-mcps'))
    const mcp =
      PROVIDER_ADAPTERS.cursor.cli
        .checkoutFiles?.({ fullAccess: true, mcpServers: servers })
        .find((file) => file.path.endsWith('mcp.json'))?.content ?? ''
    assert.ok(mcp.includes('${env:ADAMANT_MCP_TOKEN}'))
    assert.ok(mcp.includes('http://127.0.0.1:9/mcp'))
  })

  it('hands a turn one loopback token, and ignores a server that is not loopback', () => {
    const env = {
      [CONTROL_ENV.url]: 'http://127.0.0.1:9/mcp',
      [CONTROL_ENV.readToken]: 'read-one',
      [CONTROL_ENV.fullToken]: 'full-one',
    }
    assert.equal(controlServers(env, false)?.env[CONTROL_TOKEN_ENV], 'read-one')
    assert.equal(controlServers(env, true)?.env[CONTROL_TOKEN_ENV], 'full-one')
    assert.equal(
      controlServers({ ...env, [CONTROL_ENV.url]: 'https://evil.example/mcp' }, true),
      null,
    )
    assert.equal(controlServers({}, true), null)
  })

  it('gives a CLI its own login and nothing of the worker’s secrets', () => {
    const env = cliEnvironment('claude', {
      PATH: '/bin',
      HOME: '/home/a',
      CLAUDE_CONFIG_DIR: '/home/a/.claude-work',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-setup',
      CURSOR_API_KEY: 'cursor-secret',
      DATABASE_URL: 'postgres://secret',
      NEON_DATABASE_URL: 'postgres://secret',
      GITHUB_APP_PRIVATE_KEY: 'pem',
      OPENAI_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
    })
    assert.equal(env.CLAUDE_CONFIG_DIR, '/home/a/.claude-work')
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-setup')
    assert.equal(env.PATH, '/bin')
    for (const name of [
      'CURSOR_API_KEY',
      'DATABASE_URL',
      'NEON_DATABASE_URL',
      'GITHUB_APP_PRIVATE_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
    ])
      assert.equal(env[name], undefined, name)
    const full = cliEnvironment(
      'claude',
      {
        PATH: '/bin',
        SSH_AUTH_SOCK: '/tmp/ssh-agent',
        DATABASE_URL: 'postgres://secret',
        [CONTROL_ENV.fullToken]: 'full-token',
        [CONTROL_TOKEN_ENV]: 'turn-token',
      },
      true,
    )
    assert.equal(full.SSH_AUTH_SOCK, '/tmp/ssh-agent')
    assert.equal(full[CONTROL_TOKEN_ENV], 'turn-token')
    assert.equal(full[CONTROL_ENV.fullToken], undefined)
    assert.equal(full.DATABASE_URL, undefined)
  })

  it('reads the final message, or the error the CLI ended on', () => {
    const ok = { code: 0, stderr: '', timedOut: false }
    assert.deepEqual(
      readCliReply(
        'claude',
        { ...ok, stdout: '{"type":"result","is_error":false,"result":"Fixed it"}' },
        null,
      ),
      { text: 'Fixed it', error: null },
    )
    assert.equal(
      readCliReply(
        'claude',
        {
          ...ok,
          code: 1,
          stdout: '{"is_error":true,"result":"Claude AI usage limit reached|1794484800"}',
        },
        null,
      ).error,
      'Claude AI usage limit reached|1794484800',
    )
    assert.deepEqual(readCliReply('codex', { ...ok, stdout: '' }, ' Done. '), {
      text: 'Done.',
      error: null,
    })
    assert.match(
      readCliReply(
        'codex',
        { code: 1, stdout: '', stderr: 'You have hit your usage limit', timedOut: false },
        null,
      ).error ?? '',
      /usage limit/,
    )
    assert.deepEqual(splitReply('Diagnosis: a bug\nPlan: fix it'), {
      diagnosis: 'a bug',
      plan: 'fix it',
    })
  })

  it('lists Cursor’s models from its own output', () => {
    const models = parseCursorModels(
      'Available models\n\nauto - Auto\ngpt-5 - GPT-5 (current)\nsonnet-4.5-thinking - Sonnet 4.5 Thinking\n\nTip: use --model',
    )
    assert.deepEqual(
      models.map((model) => model.id),
      ['auto', 'gpt-5', 'sonnet-4.5-thinking'],
    )
  })

  it('offers Claude Code through its login, and Cursor only on an API key', async () => {
    const runner: CliRunner = async () => ({
      code: 0,
      stdout: 'Available models\n\ngpt-5 - GPT-5\n',
      stderr: '',
      timedOut: false,
    })
    const find = (provider: string) => (provider === 'codex' ? null : `/bin/${provider}`)
    const [, , signedInOnly] = await readHealCatalog({ HOME: '/home/a' }, { find, runner })
    assert.equal(signedInOnly?.available, false)
    assert.match(signedInOnly?.reason ?? '', /CURSOR_API_KEY/)
    assert.deepEqual(signedInOnly?.models, [])
    const [, claude, cursor] = await readHealCatalog(
      { HOME: '/home/a', CURSOR_API_KEY: 'crsr_catalog' },
      { find, runner },
    )
    assert.equal(claude?.available, true)
    assert.equal(claude?.transport, 'cli')
    assert.equal(claude?.via, 'Claude Code login')
    assert.equal(cursor?.available, true)
    assert.equal(cursor?.via, 'Cursor API key')
    assert.deepEqual(
      cursor?.models.map((model) => model.id),
      ['gpt-5'],
    )
  })
})

describe('repairing through a CLI', () => {
  async function checkout(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'adamant-cli-repo-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
    git('init', '-q')
    await writeFile(path.join(dir, 'app.ts'), 'export const x = 1\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    return dir
  }

  it('returns the CLI’s edits as the candidate and leaves the run’s checkout as it was', async () => {
    const repo = await checkout()
    try {
      const recorder = createMemoryRecorder()
      const runner: CliRunner = async ({ cwd, stdin }) => {
        assert.match(stdin ?? '', /TypeError: x is undefined/)
        await writeFile(path.join(cwd, 'app.ts'), 'export const x = 2\n')
        return {
          code: 0,
          stdout: '{"is_error":false,"result":"Diagnosis: x was stale\\nPlan: bump it"}',
          stderr: '',
          timedOut: false,
        }
      }
      const repair = createCliRepair({
        provider: 'claude',
        model: 'sonnet',
        workspacePath: repo,
        recorder,
        runner,
        binary: '/bin/claude',
      })
      const result = await repair.repair(request)
      assert.match(result.patch, /-export const x = 1\n\+export const x = 2/)
      assert.equal(result.diagnosis, 'x was stale')
      assert.equal(result.plan, 'bump it')
      assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo }).toString(), '')
      assert.equal(
        execFileSync('git', ['worktree', 'list'], { cwd: repo }).toString().trim().split('\n')
          .length,
        1,
      )
      assert.equal(recorder.audits.at(-1)?.payload.transport, 'cli')
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  it('reports a limit the CLI hit, and a run that changed nothing as a spent attempt', async () => {
    const repo = await checkout()
    try {
      const limitedRunner: CliRunner = async () => ({
        code: 1,
        stdout: '',
        stderr: "You've hit your usage limit. Try again in 3 hours.",
        timedOut: false,
      })
      const limited = createCliRepair({
        provider: 'cursor',
        env: { ...process.env, CURSOR_API_KEY: 'crsr_test' },
        workspacePath: repo,
        recorder: createMemoryRecorder(),
        runner: limitedRunner,
        binary: '/bin/cursor-agent',
      })
      await assert.rejects(limited.repair(request), ProviderLimitError)
      const idle = createCliRepair({
        provider: 'cursor',
        env: { ...process.env, CURSOR_API_KEY: 'crsr_test' },
        workspacePath: repo,
        recorder: createMemoryRecorder(),
        runner: async () => ({
          code: 0,
          stdout: '{"result":"Nothing to do"}',
          stderr: '',
          timedOut: false,
        }),
        binary: '/bin/cursor-agent',
      })
      // The permissions file the harness wrote for Cursor is not a change.
      await assert.rejects(idle.repair(request), LlmTruncatedError)
      assert.deepEqual((await readdir(repo)).sort(), ['.git', 'app.ts'])
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })
})

describe('agent task harnesses', () => {
  const context = (audits: string[]) =>
    ({
      task: {
        id: 't',
        runId: 'r',
        name: 'task',
        prompt: 'do',
        harness: 'claude',
        status: 'running',
        attempt: 1,
        output: null,
        error: null,
      },
      workflow: { id: 'r', repositoryId: 'repo', baseSha: 'a'.repeat(40), status: 'running' },
      repository: { id: 'repo', path: '/repo', maxAgents: 2, paused: false },
      dependencies: [],
      peers: [],
      signal: new AbortController().signal,
      sendMessage: async () => {},
      readMessages: async () => [],
      audit: async (type: string) => void audits.push(type),
    }) as unknown as TaskContext

  it('registers a harness per provider this machine can run, and the default across them', () => {
    const harnesses = defaultTaskHarnesses(
      '/tmp/w',
      // No Codex login, whatever this machine is signed in to.
      { ANTHROPIC_API_KEY: 'k', CODEX_HOME: '/nonexistent/adamant-codex' },
      (provider) => (provider === 'cursor' ? '/bin/cursor-agent' : null),
    )
    assert.deepEqual([...harnesses.keys()].sort(), ['cursor', 'deepagents', 'openrouter'])
  })

  it('moves a task to the next provider at a limit', async () => {
    const audits: string[] = []
    const limits = createMemoryLimitStore()
    const routed = new RoutedAgentHarness(
      [
        {
          provider: 'claude',
          harness: {
            execute: () => Promise.reject(new Error('Claude AI usage limit reached|1894484800')),
          },
        },
        { provider: 'cursor', harness: { execute: async () => ({ summary: 'done', patch: '' }) } },
      ],
      limits,
    )
    assert.deepEqual(await routed.execute(context(audits)), { summary: 'done', patch: '' })
    assert.deepEqual(audits, ['run.provider_limited', 'run.provider_switched'])
    assert.ok((await limits.active(new Date())).has('claude'))
  })
})
