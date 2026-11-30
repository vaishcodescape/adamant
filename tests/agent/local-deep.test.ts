import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { ToolMessage } from '@langchain/core/messages'
import { type TaskContext } from '../../server/orchestrator/contract.ts'
import { stdioTool } from '../../server/agent/tool-session.ts'
import { CliAgentHarness } from '../../server/orchestrator/cli-harness.ts'
import { DeepAgentsHarness } from '../../server/orchestrator/deep-harness.ts'
import { defaultTaskHarnesses } from '../../server/orchestrator/harnesses.ts'
import { createTaskWorkspace } from '../../server/orchestrator/repository.ts'
import { ScriptedDeepModel, call } from '../helpers/deep-model.ts'

const SECRET = 'ghp_abcdefghijklmnopqrstuv'
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'adamant-local-deep-'))
  const repositoryPath = path.join(root, 'repository')
  const workspaceRoot = path.join(root, 'workspaces')
  await mkdir(repositoryPath)
  git(repositoryPath, 'init', '-q')
  git(repositoryPath, 'config', 'user.email', 'test@example.com')
  git(repositoryPath, 'config', 'user.name', 'Adamant Test')
  await writeFile(path.join(repositoryPath, 'README.md'), `Repository evidence\n${SECRET}\n`)
  await writeFile(path.join(repositoryPath, '.env'), `API_KEY=${SECRET}\n`)
  git(repositoryPath, 'add', '.')
  git(repositoryPath, 'commit', '-qm', 'test snapshot')
  const baseSha = git(repositoryPath, 'rev-parse', 'HEAD')
  const repository = { id: randomUUID(), path: repositoryPath, maxAgents: 1, paused: false }
  const workflow = {
    id: randomUUID(),
    repositoryId: repository.id,
    baseSha,
    status: 'running' as const,
  }
  const task = {
    id: randomUUID(),
    runId: workflow.id,
    name: 'investigator',
    prompt: 'Inspect the repository',
    harness: 'deepagents',
    status: 'running' as const,
    attempt: 1,
    output: null,
    error: null,
  }
  const audits: { type: string; payload: Record<string, unknown> }[] = []
  const context: TaskContext = {
    task,
    workflow,
    repository,
    dependencies: [],
    peers: [],
    signal: new AbortController().signal,
    async sendMessage() {},
    async readMessages() {
      return []
    },
    async audit(type, payload) {
      audits.push({ type, payload })
    },
  }
  return {
    root,
    repositoryPath,
    workspaceRoot,
    task,
    context,
    audits,
    async close() {
      await rm(root, { recursive: true, force: true })
    },
  }
}

const toolOutput = (model: ScriptedDeepModel) =>
  model.seen
    .flat()
    .filter(ToolMessage.isInstance)
    .map((message) => String(message.content))

describe('local Deep Agents harness', () => {
  it('routes an explicit OpenRouter task to its account and model', async (t) => {
    const f = await fixture()
    const apiKey = 'sk-or-v1-test-fixture-only'
    const model = 'openai/gpt-4.1-mini'
    const request = t.mock.method(
      globalThis,
      'fetch',
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        Response.json({ error: { message: 'Test request stopped' } }, { status: 401 }),
    )
    try {
      const noCli = () => null
      assert.equal(defaultTaskHarnesses(f.workspaceRoot, {}, noCli).has('openrouter'), true)
      const harness = defaultTaskHarnesses(
        f.workspaceRoot,
        { OPENROUTER_API_KEY: apiKey, ADAMANT_OPENROUTER_MODEL: 'other/incorrect-default' },
        noCli,
      ).get('openrouter')
      assert.ok(harness)
      await assert.rejects(harness.execute({ ...f.context, task: { ...f.context.task, model } }))
      assert.equal(request.mock.callCount(), 1)
      const [url, init] = request.mock.calls[0]?.arguments ?? []
      assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions')
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${apiKey}`)
      assert.equal(JSON.parse(String(init?.body)).model, model)
      assert.ok(!JSON.stringify(f.audits).includes(apiKey))
    } finally {
      await f.close()
    }
  })

  it('reads committed repository evidence and returns structured task_result without network calls', async () => {
    const f = await fixture()
    try {
      const model = new ScriptedDeepModel([
        call('list_files', { under: null }),
        call('read_repo_file', { path: 'README.md', startLine: null, lineCount: null }),
        call('task_result', { summary: 'README documents repository evidence.', patch: '' }),
      ])
      const result = await new DeepAgentsHarness({
        workspaceRoot: f.workspaceRoot,
        model,
      }).execute(f.context)
      assert.deepEqual(result, { summary: 'README documents repository evidence.', patch: '' })
      assert.ok(toolOutput(model).some((text) => text.includes('README.md')))
      assert.ok(toolOutput(model).some((text) => text.includes('Repository evidence')))
      assert.ok(!toolOutput(model).some((text) => text.includes(SECRET)))
      assert.ok(!model.seen.flat().some((message) => String(message.content).includes(SECRET)))
      assert.ok(
        f.audits.some(({ type, payload }) => type === 'agent.usage' && payload.requests === 3),
      )
      assert.equal(
        await readFile(path.join(f.repositoryPath, 'README.md'), 'utf8'),
        `Repository evidence\n${SECRET}\n`,
      )
    } finally {
      await f.close()
    }
  })

  it('denies unknown shell and publication tools while allowing scoped peer messages', async () => {
    const f = await fixture()
    try {
      const peerId = randomUUID()
      let sent: unknown[] = []
      f.context.peers.push({ id: peerId, name: 'reviewer' })
      f.context.sendMessage = async (...args: [string, string]) => {
        sent = args
      }
      const model = new ScriptedDeepModel([
        call('execute', { command: 'cat .env' }),
        call('merge_pull_request', { prNumber: 1 }),
        call('send_message', { recipientId: peerId, body: 'README is the relevant source.' }),
        call('read_messages', {}),
        call('task_result', { summary: 'Inspected README.', patch: '' }),
      ])
      const result = await new DeepAgentsHarness({
        workspaceRoot: f.workspaceRoot,
        model,
      }).execute(f.context)
      assert.equal(result.summary, 'Inspected README.')
      assert.deepEqual(sent, [peerId, 'README is the relevant source.'])
      assert.ok(
        f.audits.some(
          ({ type, payload }) =>
            type === 'agent.tool' && payload.name === 'execute' && payload.outcome === 'error',
        ),
      )
      assert.ok(
        f.audits.some(
          ({ type, payload }) =>
            type === 'agent.tool' &&
            payload.name === 'merge_pull_request' &&
            payload.outcome === 'error',
        ),
      )
      assert.ok(!toolOutput(model).some((text) => text.includes(SECRET)))
      assert.ok(!model.seen.flat().some((message) => String(message.content).includes(SECRET)))
    } finally {
      await f.close()
    }
  })

  it('returns a catchable error when the model call budget is exhausted', async () => {
    const f = await fixture()
    try {
      const model = new ScriptedDeepModel([
        call('list_files', { under: null }),
        call('task_result', { summary: 'Must not be requested.', patch: '' }),
      ])
      await assert.rejects(
        new DeepAgentsHarness({
          workspaceRoot: f.workspaceRoot,
          model,
          maxModelCalls: 1,
        }).execute(f.context),
        /model-call budget exhausted/i,
      )
      assert.equal(model.seen.length, 1)
      assert.ok(
        f.audits.some(({ type, payload }) => type === 'agent.usage' && payload.requests === 1),
      )
    } finally {
      await f.close()
    }
  })

  it('lists and reads tracked paths containing non-ASCII characters', async () => {
    const f = await fixture()
    try {
      const directory = path.join(f.repositoryPath, 'café')
      await mkdir(directory)
      const unicodeFile = path.join(directory, 'naïve.txt')
      await writeFile(unicodeFile, 'unicode repository content\n')
      git(f.repositoryPath, 'add', '.')
      git(f.repositoryPath, 'commit', '-qm', 'add unicode path')
      f.context.workflow.baseSha = git(f.repositoryPath, 'rev-parse', 'HEAD')
      const model = new ScriptedDeepModel([
        call('list_files', { under: null }),
        call('read_repo_file', {
          path: 'café/naïve.txt',
          startLine: null,
          lineCount: null,
        }),
        call('task_result', { summary: 'Read the Unicode path.', patch: '' }),
      ])

      await new DeepAgentsHarness({
        workspaceRoot: f.workspaceRoot,
        model,
      }).execute(f.context)

      assert.ok(toolOutput(model).some((text) => text.includes('café/naïve.txt')))
      assert.ok(toolOutput(model).some((text) => text.includes('unicode repository content')))
    } finally {
      await f.close()
    }
  })

  it('does not run a repository smudge filter while creating the task workspace', async () => {
    const f = await fixture()
    try {
      const marker = path.join(f.root, 'smudge-filter-ran')
      const filterScript = path.join(f.root, 'smudge-filter.sh')
      await writeFile(filterScript, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o700 })
      await chmod(filterScript, 0o700)
      await writeFile(path.join(f.repositoryPath, '.gitattributes'), 'filtered.txt filter=marker\n')
      await writeFile(path.join(f.repositoryPath, 'filtered.txt'), 'tracked filter content\n')
      git(f.repositoryPath, 'add', '.')
      git(f.repositoryPath, 'commit', '-qm', 'add smudge-filter fixture')
      git(f.repositoryPath, 'config', 'filter.marker.smudge', filterScript)
      git(f.repositoryPath, 'config', 'filter.marker.required', 'true')
      const sha = git(f.repositoryPath, 'rev-parse', 'HEAD')

      const workspace = await createTaskWorkspace(
        f.repositoryPath,
        f.workspaceRoot,
        randomUUID(),
        sha,
        new AbortController().signal,
      )

      assert.equal(workspace.startsWith(f.workspaceRoot), true)
      await assert.rejects(readFile(marker))

      const taskId = randomUUID()
      await new CliAgentHarness('claude', {
        workspaceRoot: f.workspaceRoot,
        binary: '/bin/claude',
        env: {},
        runner: async () => ({
          code: 0,
          stdout: '{"result":"read"}',
          stderr: '',
          timedOut: false,
        }),
      }).execute({
        ...f.context,
        task: { ...f.context.task, id: taskId, harness: 'claude' },
        workflow: { ...f.context.workflow, baseSha: sha },
      })

      await assert.rejects(readFile(marker))
      assert.equal(
        await readFile(path.join(f.workspaceRoot, taskId, 'filtered.txt'), 'utf8'),
        'tracked filter content\n',
      )
    } finally {
      await f.close()
    }
  })

  it('pages the complete large dependency result and can still read later prerequisites', async () => {
    const f = await fixture()
    try {
      f.context.dependencies = [
        { name: 'first', output: { summary: 'First result', patch: 'x'.repeat(50_000) } },
        { name: 'second', output: { summary: 'LATE_PREREQUISITE_MARKER', patch: '' } },
      ]
      const model = new ScriptedDeepModel([
        call('read_dependency', { name: 'first', offset: 48_000, length: 8_000 }),
        call('read_dependency', { name: 'second', offset: 0, length: 8_000 }),
        call('task_result', { summary: 'Read both prerequisite results.', patch: '' }),
      ])
      const result = await new DeepAgentsHarness({
        workspaceRoot: f.workspaceRoot,
        model,
      }).execute(f.context)

      assert.equal(result.summary, 'Read both prerequisite results.')
      const pages = toolOutput(model).map(
        (text) =>
          JSON.parse(text) as {
            totalCharacters: number
            offset: number
            content: string
            nextOffset: number | null
          },
      )
      const firstPage = pages.find(({ offset }) => offset === 48_000)
      const secondPage = pages.find(({ content }) => content.includes('LATE_PREREQUISITE_MARKER'))
      assert.ok(firstPage)
      assert.ok(secondPage)
      assert.equal(
        firstPage.totalCharacters,
        JSON.stringify(f.context.dependencies[0]?.output).length,
      )
      assert.equal(firstPage.nextOffset, null)
      assert.ok(firstPage.content.includes('x'.repeat(2000)))
      assert.ok(secondPage.content.includes('LATE_PREREQUISITE_MARKER'))
      const initialPrompt =
        model.seen[0]?.map((message) => String(message.content)).join('\n') ?? ''
      assert.ok(initialPrompt.includes('LATE_PREREQUISITE_MARKER'))
      assert.ok(!initialPrompt.includes('x'.repeat(100)))
    } finally {
      await f.close()
    }
  })

  it('starts a registered tool, uses it, and closes it even if the agent forgets', async () => {
    const f = await fixture()
    try {
      const script = path.join(f.root, 'echo-tool.mjs')
      const pidFile = path.join(f.root, 'tool.pid')
      await writeFile(
        script,
        `import { writeFileSync } from 'node:fs'
writeFileSync(process.argv[2], String(process.pid))
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  const nl = buf.indexOf('\\n')
  if (nl < 0) return
  const msg = JSON.parse(buf.slice(0, nl))
  process.stdout.write(JSON.stringify({ id: msg.id, output: String(msg.input).toUpperCase() }) + '\\n')
})
`,
      )
      const model = new ScriptedDeepModel([
        call('execute', { command: 'cat .env' }),
        call('start_tool', { name: 'shell' }),
        call('start_tool', { name: 'echo' }),
        call('call_tool', { name: 'echo', input: 'hello' }),
        call('task_result', { summary: 'Used the echo tool.', patch: '' }),
      ])
      const result = await new DeepAgentsHarness({
        workspaceRoot: f.workspaceRoot,
        model,
        tools: [
          stdioTool({
            name: 'echo',
            description: 'Echo text',
            command: process.execPath,
            args: [script, pidFile],
            cwd: f.root,
          }),
        ],
      }).execute(f.context)
      assert.equal(result.summary, 'Used the echo tool.')
      assert.ok(toolOutput(model).some((text) => text.includes('HELLO')))
      assert.ok(!toolOutput(model).some((text) => text.includes(SECRET)))
      const pid = Number(await readFile(pidFile, 'utf8'))
      assert.throws(() => process.kill(pid, 0))
    } finally {
      await f.close()
    }
  })
})
