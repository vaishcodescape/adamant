import { type BaseChatModel } from '@langchain/core/language_models/chat_models'
import { PROVIDER_DEFINITIONS, type HealModelOption } from '@adamant/contract'
import { type ModelEndpoint, type ProviderAdapter } from '../adapter.ts'
import {
  PACKAGE_REGISTRIES,
  readJsonReply,
  resumeOf,
  trimmedModel,
  type CliMcpServer,
  type CliNetwork,
} from '../cli.ts'
import { argumentOf, contentTodo, planOf, record, toolName, type CliEvent } from '../cli-events.ts'
import { tokenCount } from '../usage-ledger.ts'

const ALL_EFFORTS: HealModelOption['efforts'] = ['low', 'medium', 'high', 'xhigh']

/** Pinned model ids, which both the Messages API and Claude Code's `--model` take. */
export const CLAUDE_HEAL_MODELS: readonly HealModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-fable-5-5', label: 'Fable 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ALL_EFFORTS },
]
export const DEFAULT_CLAUDE_HEAL_MODEL = 'claude-opus-5-5'

/** Claude Code's file tools. Bash is added only for a sandboxed turn; web and sub-agents stay refused. */
const TOOLS = ['Read', 'Edit', 'MultiEdit', 'Write', 'Glob', 'Grep', 'LS', 'TodoWrite']
const DENIED = ['Bash', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit']

/**
 * Bash runs only when Claude's own sandbox is on. `--permission-prompts none` denies a command
 * that still needs approval, so a sandbox that did not start cannot run one on the host.
 * Network egress is empty unless the turn may install packages, and then only to registries.
 */
const sandboxSettings = (network: CliNetwork) =>
  JSON.stringify({
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      network: { allowedDomains: network === 'packages' ? [...PACKAGE_REGISTRIES] : [] },
    },
  })

/**
 * The app's tools, and no other MCP server. The header names the env var; the token itself stays
 * in the environment, where `--mcp-config` expands `${NAME}` and an argument list would show it.
 */
function mcpArgs(servers: readonly CliMcpServer[] | undefined): string[] {
  if (servers === undefined || servers.length === 0) return []
  const mcpServers: Record<string, unknown> = {}
  for (const server of servers) {
    mcpServers[server.name] = {
      type: 'http',
      url: server.url,
      headers: { Authorization: `Bearer \${${server.tokenEnv}}` },
    }
  }
  return ['--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers })]
}

/** Claude Code's tool names in the app's words. */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'read_file',
  write: 'write_file',
  edit: 'edit_file',
  multiedit: 'edit_file',
  notebookedit: 'edit_file',
  bash: 'shell',
  grep: 'grep',
  glob: 'glob',
  ls: 'list_files',
  todowrite: 'write_todos',
  task: 'task',
  webfetch: 'web',
  websearch: 'web',
}

const clients = new Map<string, BaseChatModel>()

function endpoint(explicit: string | undefined, env: NodeJS.ProcessEnv): ModelEndpoint {
  if (explicit) return { apiKey: explicit }
  // The desktop sends the token from `claude setup-token`. It authenticates as a bearer, and it
  // wins over a server API key so a heal bills the person's subscription.
  const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  if (token) return { apiKey: token, bearer: true }
  const name = PROVIDER_DEFINITIONS.claude.apiKeyEnv
  const key = name === null ? undefined : env[name]?.trim()
  if (!key) {
    throw new Error(
      'Claude heals need CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`, or ANTHROPIC_API_KEY, in the host environment',
    )
  }
  return { apiKey: key }
}

export const claude: ProviderAdapter = {
  id: 'claude',
  // Claude Code streams one JSON event per line and ends with the result. A heal gets file tools.
  // A workspace turn may start commands inside Claude's sandbox; a prompt nobody can answer is
  // still refused.
  cli: {
    loginEnv: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'],
    signIn: 'Run `claude` in a terminal and sign in with /login, then try again.',
    invocation: (input) => {
      const model = trimmedModel(input)
      const resume = resumeOf(input)
      const full = input.fullAccess === true
      // Full access is the CLI's own bypass: every tool, no sandbox. A sandboxed turn still
      // gets Bash only inside Claude's sandbox, and a heal gets neither.
      const commandTools = input.commandTools === true && !full
      const mcpTools = (input.mcpServers ?? []).map((server) => `mcp__${server.name}`)
      return {
        args: [
          '-p',
          '--output-format',
          'stream-json',
          '--verbose',
          ...(resume ? ['--resume', resume] : []),
          ...(full ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits']),
          // Nobody is there to answer a prompt, so anything the bypass did not cover is refused.
          '--permission-prompts',
          'none',
          ...(commandTools ? ['--settings', sandboxSettings(input.network ?? 'none')] : []),
          ...(model ? ['--model', model] : []),
          ...(input.effort ? ['--effort', input.effort] : []),
          ...(full
            ? []
            : [
                '--allowedTools',
                ...(commandTools ? [...TOOLS, 'Bash'] : TOOLS),
                ...mcpTools,
                '--disallowedTools',
                ...(commandTools ? DENIED.filter((name) => name !== 'Bash') : DENIED),
              ]),
          ...mcpArgs(input.mcpServers),
        ],
        stdin: input.prompt,
      }
    },
    readReply: (outcome) => readJsonReply('Claude', outcome),
    // stream-json closes with a `result` event that carries the session's tokens.
    readUsage: (event) => {
      const usage = event.type === 'result' ? record(event.usage) : null
      if (usage === null) return null
      return {
        inputTokens: tokenCount(usage.input_tokens),
        outputTokens: tokenCount(usage.output_tokens),
        cacheReadTokens: tokenCount(usage.cache_read_input_tokens),
        cacheWriteTokens: tokenCount(usage.cache_creation_input_tokens),
      }
    },
    // A tool call is reported with its result, which arrives in the next user message.
    readEvent: (event, context) => {
      const events = context.session(event.session_id)
      const content = record(event.message)?.content
      if (!Array.isArray(content)) return events
      for (const part of content) {
        const block = record(part)
        if (block === null) continue
        if (block.type === 'tool_use' && typeof block.name === 'string') {
          const input = record(block.input)
          const name = toolName(block.name, TOOL_NAMES)
          if (name === 'write_todos') {
            const todos = planOf(input?.todos, contentTodo)
            if (todos !== null) events.push({ kind: 'plan', todos })
          }
          if (typeof block.id === 'string')
            context.started.set(block.id, { name, detail: context.detail(argumentOf(input)) })
        } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          const call = context.started.get(block.tool_use_id)
          context.started.delete(block.tool_use_id)
          if (call !== undefined && call.name !== 'write_todos')
            events.push({ kind: 'step', ...call, ok: block.is_error !== true } satisfies CliEvent)
        }
      }
      return events
    },
  },
  // A setup token or an API key both reach the Messages API. The CLI login directory does not.
  api: {
    via: (env) => {
      if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return 'CLAUDE_CODE_OAUTH_TOKEN'
      const name = PROVIDER_DEFINITIONS.claude.apiKeyEnv
      return name !== null && env[name]?.trim() ? name : null
    },
    endpoint,
    modelId: (model) => model ?? DEFAULT_CLAUDE_HEAL_MODEL,
    async chatModel(options, env) {
      const auth = endpoint(options.apiKey, env)
      const model = options.model ?? DEFAULT_CLAUDE_HEAL_MODEL
      if (!model.startsWith('claude-')) throw new Error(`${model} is not a Claude model`)
      const effort = options.effort ?? 'high'
      const identity = `${auth.bearer === true ? 'bearer' : 'key'}:${auth.apiKey}:${model}:${effort}`
      const cached = clients.get(identity)
      if (cached) return cached
      const { ChatAnthropic } = await import('@langchain/anthropic')
      const { default: Anthropic } = await import('@anthropic-ai/sdk')
      // ChatAnthropic sends `x-api-key` whenever an apiKey is set. A setup token must be the only
      // credential, as `Authorization: Bearer`.
      const bearer =
        auth.bearer === true
          ? {
              createClient: (clientOptions: ConstructorParameters<typeof Anthropic>[0] = {}) =>
                new Anthropic({ ...clientOptions, apiKey: null, authToken: auth.apiKey }),
            }
          : { apiKey: auth.apiKey }
      const client = new ChatAnthropic({
        ...bearer,
        model,
        // Thinking is always on for these models; effort is the one depth control.
        thinking: { type: 'adaptive' },
        outputConfig: { effort },
        maxTokens: 64_000,
        // Streamed so a long repair turn is not cut off by the HTTP timeout.
        streaming: true,
        maxRetries: 2,
        clientOptions: { timeout: 300_000 },
      })
      clients.set(identity, client)
      return client
    },
  },
  cliAccess: {
    via: 'Claude Code login',
    missing:
      'Install Claude Code and sign in to heal with your subscription, or configure a server provider on the worker.',
  },
  models: async () => [...CLAUDE_HEAL_MODELS],
}
