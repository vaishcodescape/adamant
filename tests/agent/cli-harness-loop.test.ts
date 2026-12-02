import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { type SandboxOutcome } from '../../server/agent/deps.ts'
import { PACKAGE_REGISTRIES, runCli, type CliRunner } from '../../server/agent/providers/cli.ts'
import { CONTROL_ENV, CONTROL_TOKEN_ENV } from '../../server/agent/providers/control-env.ts'
import { cliInvocation } from '../../server/agent/providers/registry.ts'
import { createCliRepair, cliRepairPrompt } from '../../server/agent/providers/cli-repair.ts'
import { runProviderCli } from '../../server/agent/providers/cli-run.ts'
import {
  createMemoryLimitStore,
  ProviderUnavailableError,
} from '../../server/agent/providers/limits.ts'
import { createMemoryRecorder } from '../../server/agent/recorder.ts'
import {
  CliAgentHarness,
  RoutedAgentHarness,
  forStep,
  packageInstalls,
  sandboxCommands,
  workspaceInstructions,
} from '../../server/orchestrator/cli-harness.ts'
import { composeAgentTaskPrompt, type TaskContext } from '../../server/orchestrator/contract.ts'

const SESSION = '023cfa8f-901b-4e02-b405-1377db9027ed'
const request = {
  failure: {
    firstError: 'Expected 3 to equal 5',
    location: 'app.ts:1',
    failingTests: ['sum adds'],
    excerpt: 'boom',
  },
  sources: [],
  previousAttempt: null,
}

/** A Claude Code stream-json transcript of one turn that edited a file. */
const stream = (result: string) =>
  [
    { type: 'system', subtype: 'init', session_id: SESSION },
    {
      type: 'assistant',
      session_id: SESSION,
      message: {
        content: [
          {
            type: 'tool_use',
            id: 't1',
            name: 'TodoWrite',
            input: { todos: [{ content: 'Fix sum', status: 'in_progress' }] },
          },
          { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'app.ts' } },
        ],
      },
    },
    {
      type: 'user',
      session_id: SESSION,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
          { type: 'tool_result', tool_use_id: 't2', content: 'ok' },
        ],
      },
    },
    {
      type: 'result',
      is_error: false,
      result,
      session_id: SESSION,
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 40,
        cache_creation_input_tokens: 5,
        output_tokens: 20,
      },
    },
  ]
    .map((event) => JSON.stringify(event))
    .join('\n')

/** Plays a stream through `onLine` the way the real runner does, then returns it. */
async function emit(
  input: Parameters<CliRunner>[0],
  stdout: string,
): Promise<Awaited<ReturnType<CliRunner>>> {
  for (const line of stdout.split('\n')) input.onLine?.(line)
  return { code: 0, stdout, stderr: '', timedOut: false }
}

async function checkout(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'adamant-loop-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
  git('init', '-q')
  await writeFile(path.join(dir, 'app.ts'), 'export const sum = (a, b) => a - b\n')
  await writeFile(path.join(dir, '.gitignore'), 'node_modules\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  return dir
}

const outcome = (verdict: SandboxOutcome['verdict'], output = ''): SandboxOutcome => ({
  verdict,
  commands: ['npm test -- -t sum'],
  output,
})

describe('CLI invocation for the harness loop', () => {
  it('streams events from every CLI and resumes a session by id', () => {
    const claude = cliInvocation('claude', { prompt: 'p', lastMessageFile: '/m', resume: SESSION })
    assert.ok(claude.args.join(' ').includes('--output-format stream-json --verbose'))
    assert.deepEqual(
      claude.args.slice(claude.args.indexOf('--resume'), claude.args.indexOf('--resume') + 2),
      ['--resume', SESSION],
    )
    const cursor = cliInvocation('cursor', { prompt: 'p', lastMessageFile: '/m', resume: SESSION })
    assert.ok(cursor.args.join(' ').includes('--output-format stream-json'))
    assert.ok(cursor.args.join(' ').includes(`--resume ${SESSION}`))
    const codex = cliInvocation('codex', { prompt: 'p', lastMessageFile: '/m', resume: SESSION })
    assert.deepEqual(codex.args.slice(0, 4), ['exec', 'resume', SESSION, '--json'])
    assert.equal(codex.args.at(-1), '-')
  })

  it('never passes a session id it did not recognise as one', () => {
    for (const resume of ['--dangerously-skip-permissions', 'a b', '../x', '']) {
      const args = cliInvocation('claude', { prompt: 'p', lastMessageFile: '/m', resume }).args
      assert.ok(!args.includes('--resume'), resume)
    }
  })

  it('opens package registries only for a full-access turn with tools', () => {
    const settingsOf = (args: readonly string[]) => args[args.indexOf('--settings') + 1] ?? ''
    const full = cliInvocation('claude', {
      prompt: 'p',
      lastMessageFile: '/m',
      commandTools: true,
      network: 'packages',
    })
    assert.match(settingsOf(full.args), /registry\.npmjs\.org/)
    assert.ok(!settingsOf(full.args).includes('github.com'))
    const sandboxed = cliInvocation('claude', {
      prompt: 'p',
      lastMessageFile: '/m',
      commandTools: true,
    })
    assert.match(settingsOf(sandboxed.args), /"allowedDomains":\[\]/)
    // A heal never runs commands, so a network setting there means nothing and is not sent.
    const heal = cliInvocation('codex', { prompt: 'p', lastMessageFile: '/m', network: 'packages' })
    assert.ok(!heal.args.includes('sandbox_workspace_write.network_access=true'))
    const codex = cliInvocation('codex', {
      prompt: 'p',
      lastMessageFile: '/m',
      commandTools: true,
      network: 'packages',
    })
    assert.ok(codex.args.includes('sandbox_workspace_write.network_access=true'))
    assert.ok(PACKAGE_REGISTRIES.every((host) => !host.includes('/')))
  })

  it('tunes each access level as a coding agent', () => {
    const full = workspaceInstructions(
      composeAgentTaskPrompt({ text: 'Fix sum', mode: 'agent', access: 'full_access' }),
      'full',
    )
    assert.match(full, /coding agent/)
    assert.match(full, /smallest complete change/)
    assert.match(full, /Do not claim a check passed unless you ran it and it passed/)
    assert.match(full, /Do not push, open a pull request, or merge/)
    assert.match(full, /This turn has full access/)

    const edit = workspaceInstructions(
      composeAgentTaskPrompt({ text: 'Fix sum', mode: 'agent', access: 'auto_accept_edits' }),
      null,
    )
    assert.match(edit, /You cannot run commands on this turn/)
    assert.match(edit, /do not claim you ran it/)
    assert.doesNotMatch(edit, /This turn has full access/)

    const plan = workspaceInstructions(
      composeAgentTaskPrompt({ text: 'How does sum work?', mode: 'plan', access: 'full_access' }),
      'read',
    )
    assert.match(plan, /When it forbids edits, investigate and answer/)
    assert.match(plan, /readable on this turn/)
    assert.doesNotMatch(plan, /You cannot run commands/)
    assert.doesNotMatch(plan, /This turn has full access/)

    const debug = composeAgentTaskPrompt({
      text: 'sum is wrong',
      mode: 'debug',
      access: 'full_access',
    })
    assert.match(debug, /Reproduce the bug before editing the fix/)
    assert.match(debug, /remove every temporary line/)
  })

  it('reads the access a workspace prompt was composed with', () => {
    const full = composeAgentTaskPrompt({ text: 'x', mode: 'agent', access: 'full_access' })
    const edit = composeAgentTaskPrompt({ text: 'x', mode: 'agent', access: 'auto_accept_edits' })
    const plan = composeAgentTaskPrompt({ text: 'x', mode: 'plan', access: 'full_access' })
    assert.deepEqual(
      [full, edit, plan].map((prompt) => [sandboxCommands(prompt), packageInstalls(prompt)]),
      [
        [true, true],
        [false, false],
        [false, false],
      ],
    )
  })
})

describe('the CLI runner', () => {
  it('stops a CLI that goes quiet, and says it stalled rather than ran long', async () => {
    const lines: string[] = []
    const startedAt = Date.now()
    const result = await runCli({
      binary: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({type:"system"})); setTimeout(() => {}, 30000)'],
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? '' },
      stdin: null,
      timeoutMs: 20_000,
      // The watchdog starts at spawn, so leave room for node to start and print under CI load.
      idleTimeoutMs: 3_000,
      onLine: (line) => lines.push(line),
    })
    assert.equal(result.timedOut, true)
    assert.equal(result.idle, true)
    assert.deepEqual(lines, ['{"type":"system"}'])
    assert.ok(Date.now() - startedAt < 10_000, 'stopped by the idle watchdog, not the wall clock')
  })

  it('keeps a CLI that keeps printing alive past the idle limit', async () => {
    const result = await runCli({
      binary: process.execPath,
      args: [
        '-e',
        'let n = 0; const t = setInterval(() => { console.log(n); if (++n === 40) { clearInterval(t) } }, 100)',
      ],
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? '' },
      stdin: null,
      timeoutMs: 20_000,
      // Leave room for Windows process startup under concurrent test load.
      idleTimeoutMs: 3_000,
    })
    assert.equal(result.timedOut, false)
    assert.equal(result.code, 0)
  })

  it('tells the person how to sign the CLI in when it says it is signed out', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'adamant-signin-'))
    try {
      await assert.rejects(
        runProviderCli({
          provider: 'cursor',
          binary: '/bin/cursor-agent',
          cwd,
          prompt: 'p',
          base: 'HEAD',
          env: { CURSOR_API_KEY: 'crsr_revoked' },
          timeoutMs: 1000,
          git: async () => '',
          unrecognised: (message) => new Error(message),
          runner: async () => ({
            code: 1,
            stdout: '',
            stderr: "Error: Authentication required. Please run 'agent login' first.",
            timedOut: false,
          }),
        }),
        (error: unknown) =>
          error instanceof ProviderUnavailableError && /CURSOR_API_KEY/.test(error.message),
      )
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('never runs Cursor on the machine’s own login when it has no API key', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'adamant-signin-'))
    let ran = false
    try {
      await assert.rejects(
        runProviderCli({
          provider: 'cursor',
          binary: '/bin/cursor-agent',
          cwd,
          prompt: 'p',
          base: 'HEAD',
          env: { HOME: '/home/a' },
          timeoutMs: 1000,
          git: async () => '',
          unrecognised: (message) => new Error(message),
          runner: async () => {
            ran = true
            return { code: 0, stdout: '{"result":"ok"}', stderr: '', timedOut: false }
          },
        }),
        (error: unknown) =>
          error instanceof ProviderUnavailableError && /CURSOR_API_KEY/.test(error.message),
      )
      assert.equal(ran, false)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})

describe('the CLI heal loop', () => {
  it('checks the failing tests after a turn and resumes the same session with the output', async () => {
    const repo = await checkout()
    try {
      const recorder = createMemoryRecorder()
      const turns: { stdin: string | null; resume: string | null }[] = []
      const runner: CliRunner = async (input) => {
        const at = input.args.indexOf('--resume')
        turns.push({ stdin: input.stdin, resume: at < 0 ? null : (input.args[at + 1] ?? null) })
        const body = turns.length === 1 ? 'a * b' : 'a + b'
        await writeFile(path.join(input.cwd, 'app.ts'), `export const sum = (a, b) => ${body}\n`)
        return emit(input, stream(`Diagnosis: subtraction\nPlan: use ${body}`))
      }
      const checks: string[] = []
      let prepared = 0
      const sandbox = {
        prepare: async () => {
          prepared += 1
        },
        check: async (focus: readonly string[]) => {
          checks.push(await readFile(path.join(repo, 'app.ts'), 'utf8'))
          assert.deepEqual(focus, ['sum adds'])
          return checks.length === 1
            ? outcome('fail', 'Expected 6 to equal 5 ghp_abcdefghijklmnopqrstuv')
            : outcome('pass')
        },
      }
      const result = await createCliRepair({
        provider: 'claude',
        workspacePath: repo,
        recorder,
        runner,
        binary: '/bin/claude',
        sandbox,
      }).repair(request)

      assert.equal(turns.length, 2)
      assert.equal(turns[0]?.resume, null)
      assert.equal(turns[1]?.resume, SESSION, 'the follow-up continues the same session')
      assert.match(turns[1]?.stdin ?? '', /Expected 6 to equal 5/)
      assert.ok(!(turns[1]?.stdin ?? '').includes('ghp_abcdefghijklmnopqrstuv'))
      assert.equal(prepared, 1, 'the install started once, beside the first turn')
      assert.deepEqual(checks, [
        'export const sum = (a, b) => a * b\n',
        'export const sum = (a, b) => a + b\n',
      ])
      assert.match(result.patch, /\+export const sum = \(a, b\) => a \+ b/)
      assert.equal(result.plan, 'use a + b')
      // The checkout is the run's own; it is put back for the graph to apply the diff to.
      assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo }).toString(), '')
      assert.deepEqual(
        recorder.audits.filter((a) => a.eventType === 'run.agent_tried').map((a) => a.payload),
        [
          { try: 1, verdict: 'fail' },
          { try: 2, verdict: 'pass' },
        ],
      )
      assert.ok(
        recorder.audits.some(
          (a) =>
            a.eventType === 'agent.tool' &&
            a.payload.name === 'edit_file' &&
            a.payload.outcome === 'ok',
        ),
      )
      assert.equal(
        recorder.audits.filter((a) => a.eventType === 'run.plan_updated').length,
        1,
        'an unchanged plan is written once',
      )
      const run = recorder.audits.find((a) => a.eventType === 'agent.run')?.payload
      assert.equal(run?.turns, 2)
      // Both turns' tokens, in the shape the run's telemetry reads for the API transport too.
      assert.equal(run?.requests, 2)
      assert.deepEqual(run?.usage, { input: 200, cached: 80, output: 40, reasoning: 0 })
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  it('leaves the verdict to the graph when no focused command exists or the sandbox is down', async () => {
    for (const answer of [null, outcome('error', 'docker is not running')]) {
      const repo = await checkout()
      try {
        let turns = 0
        const runner: CliRunner = async (input) => {
          turns += 1
          await writeFile(path.join(input.cwd, 'app.ts'), 'export const sum = (a, b) => a + b\n')
          return emit(input, stream('Diagnosis: d\nPlan: p'))
        }
        const result = await createCliRepair({
          provider: 'claude',
          workspacePath: repo,
          recorder: createMemoryRecorder(),
          runner,
          binary: '/bin/claude',
          sandbox: { check: async () => answer },
        }).repair(request)
        assert.equal(turns, 1)
        assert.match(result.patch, /a \+ b/)
      } finally {
        await rm(repo, { recursive: true, force: true })
      }
    }
  })

  it('runs fast check and records agent_tried when failingTests is empty but failed CI steps exist', async () => {
    const repo = await checkout()
    try {
      const recorder = createMemoryRecorder()
      let turns = 0
      const runner: CliRunner = async (input) => {
        turns += 1
        await writeFile(path.join(input.cwd, 'app.ts'), 'export const sum = (a, b) => a + b\n')
        return emit(input, stream('Diagnosis: fixed lint\nPlan: fix'))
      }
      let checkedWithFocus: readonly string[] | null = null
      const sandbox = {
        check: async (focus: readonly string[]) => {
          checkedWithFocus = focus
          return outcome('pass')
        },
      }
      const lintRequest = {
        ...request,
        failure: {
          ...request.failure,
          failingTests: [],
        },
      }
      const result = await createCliRepair({
        provider: 'claude',
        workspacePath: repo,
        recorder,
        runner,
        binary: '/bin/claude',
        sandbox,
      }).repair(lintRequest)

      assert.equal(turns, 1)
      assert.deepEqual(checkedWithFocus, [])
      assert.deepEqual(
        recorder.audits.filter((a) => a.eventType === 'run.agent_tried').map((a) => a.payload),
        [{ try: 1, verdict: 'pass' }],
      )
      assert.match(result.patch, /a \+ b/)
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  it('starts from the commit even when the last attempt left its candidate applied', async () => {
    const repo = await checkout()
    try {
      await writeFile(path.join(repo, 'app.ts'), 'export const sum = (a, b) => a / b\n')
      await writeFile(path.join(repo, 'leftover.ts'), 'stale\n')
      let seen = ''
      const runner: CliRunner = async (input) => {
        seen = await readFile(path.join(input.cwd, 'app.ts'), 'utf8')
        await writeFile(path.join(input.cwd, 'app.ts'), 'export const sum = (a, b) => a + b\n')
        return emit(input, stream('Diagnosis: d\nPlan: p'))
      }
      const result = await createCliRepair({
        provider: 'claude',
        workspacePath: repo,
        recorder: createMemoryRecorder(),
        runner,
        binary: '/bin/claude',
      }).repair(request)
      assert.equal(seen, 'export const sum = (a, b) => a - b\n')
      assert.ok(!result.patch.includes('leftover.ts'))
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  it('reads the repository it is told to, not the one the checkout’s .git names', async () => {
    const repo = await checkout()
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'adamant-loop-git-'))
    try {
      // The run's repository is kept outside the checkout; what sits at `.git` is someone else's.
      const gitDir = path.join(elsewhere, 'real.git')
      await rename(path.join(repo, '.git'), gitDir)
      execFileSync('git', ['init', '-q'], { cwd: repo })
      const runner: CliRunner = async (input) => {
        await writeFile(path.join(input.cwd, 'app.ts'), 'export const sum = (a, b) => a + b\n')
        return emit(input, stream('Diagnosis: d\nPlan: p'))
      }
      const result = await createCliRepair({
        provider: 'claude',
        workspacePath: repo,
        gitEnv: () => ({ GIT_DIR: gitDir, GIT_WORK_TREE: repo }),
        recorder: createMemoryRecorder(),
        runner,
        binary: '/bin/claude',
      }).repair(request)
      assert.match(result.patch, /^-export const sum = \(a, b\) => a - b$/m)
      assert.match(result.patch, /^\+export const sum = \(a, b\) => a \+ b$/m)
    } finally {
      await rm(repo, { recursive: true, force: true })
      await rm(elsewhere, { recursive: true, force: true })
    }
  })

  it('instructs the agent that deploy configs and secrets are off-limits when kind is cd', () => {
    const prompt = cliRepairPrompt({
      ...request,
      kind: 'cd',
    })
    assert.match(prompt, /deployment \(CD\) failure/)
    assert.match(prompt, /Dockerfile, docker-compose, vercel\.json, netlify\.toml, fly\.toml/)
    assert.match(prompt, /secrets are off-limits/)
  })
})

describe('the workspace CLI harness', () => {
  it('gives itself a CLI-sized budget, streams its steps and runs unsandboxed on full access', async () => {
    const repo = await checkout()
    const root = await mkdtemp(path.join(tmpdir(), 'adamant-tasks-'))
    try {
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim()
      const audits: { type: string; payload: Record<string, unknown> }[] = []
      let args: readonly string[] = []
      let prompt = ''
      let seenEnv: Record<string, string> = {}
      let replacement = 'export const sum = (a, b) => a + b\n'
      const harness = new CliAgentHarness('claude', {
        workspaceRoot: root,
        binary: '/bin/claude',
        env: {
          [CONTROL_ENV.url]: 'http://127.0.0.1:9/mcp',
          [CONTROL_ENV.readToken]: 'read-token-value',
          [CONTROL_ENV.fullToken]: 'full-token-value',
          DATABASE_URL: 'postgres://secret',
        },
        runner: async (input) => {
          args = input.args
          prompt = input.stdin ?? ''
          seenEnv = input.env
          await writeFile(path.join(input.cwd, 'app.ts'), replacement)
          return emit(input, stream('Changed sum.'))
        },
      })
      assert.ok((harness.timeoutMs ?? 0) >= 30 * 60_000)
      const context = {
        task: {
          id: '11111111-1111-4111-8111-111111111111',
          runId: '22222222-2222-4222-8222-222222222222',
          name: 'agent-prompt',
          prompt: composeAgentTaskPrompt({ text: 'Fix sum', mode: 'agent', access: 'full_access' }),
          harness: 'claude',
          status: 'running',
          attempt: 1,
          output: null,
          error: null,
        },
        workflow: { id: 'w', repositoryId: 'r', baseSha: head, status: 'running' },
        repository: { id: 'r', path: repo, maxAgents: 1, paused: false },
        dependencies: [],
        peers: [],
        signal: new AbortController().signal,
        sendMessage: async () => {},
        readMessages: async () => [],
        audit: async (type: string, payload: Record<string, unknown>) => {
          audits.push({ type, payload })
        },
      } as unknown as TaskContext
      const output = await harness.execute(context)
      assert.equal(output.summary, 'Changed sum.')
      assert.match(output.patch, /^\+export const sum = \(a, b\) => a \+ b$/m)
      const joined = args.join('\n')
      assert.ok(args.includes('--dangerously-skip-permissions'))
      assert.ok(!args.includes('--settings'))
      assert.ok(joined.includes('http://127.0.0.1:9/mcp'))
      assert.ok(!joined.includes('full-token-value'))
      assert.ok(!joined.includes('read-token-value'))
      assert.equal(seenEnv[CONTROL_TOKEN_ENV], 'full-token-value')
      assert.equal(seenEnv.DATABASE_URL, undefined)
      assert.equal(seenEnv[CONTROL_ENV.fullToken], undefined)
      assert.match(prompt, /todo list/)
      assert.match(prompt, /stop every process you started/)
      assert.match(prompt, /full access/)
      assert.match(prompt, /Adamant's own actions/)
      assert.deepEqual(
        audits.filter((a) => a.type === 'agent.tool').map((a) => a.payload),
        [{ name: 'edit_file', detail: 'app.ts', outcome: 'ok' }],
      )
      assert.ok(audits.some((a) => a.type === 'agent.plan'))
      replacement = '// A large feature change\n'.repeat(10_000)
      await assert.rejects(harness.execute(context), /proposed changes are too large to review/)
    } finally {
      await rm(repo, { recursive: true, force: true })
      await rm(root, { recursive: true, force: true })
    }
  })

  it('routes with a budget long enough for its slowest provider', () => {
    const quick = { execute: async () => ({ summary: 's', patch: '' }) }
    const slow = { ...quick, timeoutMs: 30 * 60_000 }
    const limits = createMemoryLimitStore()
    assert.equal(
      new RoutedAgentHarness(
        [
          { provider: 'codex', harness: quick },
          { provider: 'claude', harness: slow },
        ],
        limits,
      ).timeoutMs,
      30 * 60_000,
    )
    assert.equal(
      new RoutedAgentHarness([{ provider: 'codex', harness: quick }], limits).timeoutMs,
      undefined,
    )
  })
})

describe('a task model on a fallback provider', () => {
  const context = (harness: string) =>
    ({ task: { harness, model: 'claude-opus-5-5', effort: 'high' } }) as unknown as TaskContext
  it('stays with the provider it was chosen for', () => {
    assert.equal(forStep(context('claude'), 'claude', 0).task.model, 'claude-opus-5-5')
    const fallback = forStep(context('claude'), 'codex', 1)
    assert.equal(fallback.task.model, null)
    assert.equal(fallback.task.effort, null)
  })
  it('stays with the first step of the generic harness only', () => {
    assert.equal(forStep(context('deepagents'), 'codex', 0).task.model, 'claude-opus-5-5')
    assert.equal(forStep(context('deepagents'), 'claude', 1).task.model, null)
  })
})

describe('which failed tasks are retried', () => {
  it('does not repeat a stalled, timed-out or unrunnable turn', async () => {
    const { isRetryable } = await import('../../server/orchestrator/runtime.ts')
    const live = new AbortController().signal
    assert.equal(isRetryable(new Error('The CLI stopped making progress (no output)'), live), false)
    assert.equal(isRetryable(new ProviderUnavailableError('codex', 'sign in'), live), false)
    assert.equal(isRetryable(new Error('socket hang up'), live), true)
    const aborted = AbortSignal.abort()
    assert.equal(isRetryable(new Error('socket hang up'), aborted), false)
  })
})
