import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type BaseChatModel } from '@langchain/core/language_models/chat_models'
import { z } from 'zod'
import { HealEffortSchema, HealModelIdSchema, type HealModelOption } from '@adamant/contract'
import { type ModelContext, type ProviderAdapter } from '../adapter.ts'
import { readLastMessageReply, resumeOf, trimmedModel, type CliMcpServer } from '../cli.ts'
import { planOf, record, text, toolName, type CliEvent, type EventContext } from '../cli-events.ts'
import { tokenCount } from '../usage-ledger.ts'
import { CODEX_RESPONSES_BASE, codexHome, modelEndpoint, openAiSource } from './codex-endpoint.ts'

const ALL_EFFORTS: HealModelOption['efforts'] = ['low', 'medium', 'high', 'xhigh']
const DEFAULT_MODEL = 'gpt-6'
/**
 * What a ChatGPT Codex account is asked for when nobody has named a model it accepts.
 * `gpt-6` is the API default and that account returns 400 for it; the CLI's current account
 * default is this slug.
 */
const CHATGPT_ACCOUNT_MODEL = 'gpt-6.2-sol'

function acceptedModel(model: string | undefined): string | undefined {
  return model && model !== DEFAULT_MODEL ? model : undefined
}

/**
 * The model a Codex request names. A ChatGPT account rejects `gpt-6`, so that name is dropped
 * and the account's own model (or the CLI's account default) is sent instead. An API key still
 * uses `gpt-6` when nothing else was chosen.
 */
export function codexModelId(
  requested: string | undefined,
  endpoint: { model?: string | undefined; baseURL?: string | undefined },
): string {
  const account = acceptedModel(endpoint.model)
  if (endpoint.baseURL !== CODEX_RESPONSES_BASE) return requested ?? account ?? DEFAULT_MODEL
  return acceptedModel(requested) ?? account ?? CHATGPT_ACCOUNT_MODEL
}

/** Codex's item types in the app's words. */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  command_execution: 'shell',
  file_change: 'edit_file',
  web_search: 'web',
  mcp_tool_call: 'mcp',
}

/**
 * Routes every call that opens with the same block to the same cache. A digest of that block is
 * stable across the steps and attempts of a run, carries nothing from the run itself, and differs
 * between agents whose prompts differ anyway.
 */
export function promptCacheKey(shared: string): string {
  return createHash('sha256').update(shared).digest('hex').slice(0, 32)
}

const ModelsCache = z.object({
  models: z
    .array(
      z.object({
        slug: HealModelIdSchema,
        display_name: z.string().min(1).max(200),
        visibility: z.string(),
        supported_reasoning_levels: z.array(z.object({ effort: z.string() })).default([]),
      }),
    )
    .max(100),
})

/** The worker's configured models, then the ones the Codex CLI cached from its account. */
async function readModels({ env }: ModelContext): Promise<HealModelOption[]> {
  const models = new Map<string, HealModelOption>()
  const configured = [env.OPENAI_MODEL, ...(env.ADAMANT_HEAL_MODELS ?? '').split(',')]
  for (const candidate of configured) {
    const id = HealModelIdSchema.safeParse(candidate)
    if (id.success) models.set(id.data, { id: id.data, label: id.data, efforts: ALL_EFFORTS })
  }
  const file = join(codexHome(env), 'models_cache.json')
  try {
    if ((await stat(file)).size <= 2_000_000) {
      const cache = ModelsCache.parse(JSON.parse(await readFile(file, 'utf8')))
      for (const model of cache.models) {
        if (model.visibility !== 'list') continue
        const efforts = model.supported_reasoning_levels.flatMap(({ effort }) => {
          const parsed = HealEffortSchema.safeParse(effort)
          return parsed.success ? [parsed.data] : []
        })
        models.set(model.slug, {
          id: model.slug,
          label: model.display_name,
          efforts: [...new Set(efforts)],
        })
      }
    }
  } catch {
    // A missing or stale CLI cache must not prevent using the configured worker default.
  }
  return [...models.values()].slice(0, 100)
}

/** Codex reports items as they start and complete; a step is reported when it completes. */
function readEvent(event: Record<string, unknown>, context: EventContext): CliEvent[] {
  if (event.type === 'thread.started') return context.session(event.thread_id)
  const item = record(event.item)
  if (item === null || typeof item.type !== 'string') return []
  if (item.type === 'todo_list') {
    const todos = planOf(item.items, (entry) => {
      const content = text(entry.text)
      return content === null
        ? null
        : { content, status: entry.completed === true ? 'completed' : 'pending' }
    })
    return todos === null ? [] : [{ kind: 'plan', todos }]
  }
  if (event.type !== 'item.completed') return []
  if (item.type === 'command_execution') {
    return [
      {
        kind: 'step',
        name: 'shell',
        detail: context.detail(text(item.command)),
        ok: item.exit_code === 0,
      },
    ]
  }
  if (item.type === 'file_change' && Array.isArray(item.changes)) {
    return item.changes.slice(0, 20).flatMap((change): CliEvent[] => {
      const entry = record(change)
      const path = text(entry?.path)
      if (path === null) return []
      const name =
        entry?.kind === 'add'
          ? 'write_file'
          : entry?.kind === 'delete'
            ? 'delete_file'
            : 'edit_file'
      return [{ kind: 'step', name, detail: context.detail(path), ok: item.status !== 'failed' }]
    })
  }
  if (item.type === 'web_search' || item.type === 'mcp_tool_call') {
    return [
      {
        kind: 'step',
        name: toolName(item.type, TOOL_NAMES),
        detail: context.detail(text(item.query) ?? text(item.tool)),
        ok: item.status !== 'failed',
      },
    ]
  }
  return []
}

/**
 * Codex takes the server on the command line and reads the bearer token from the environment.
 * `approve` is what lets a headless turn call the tools; without it, each call waits for a person.
 */
function mcpArgs(servers: readonly CliMcpServer[] | undefined): string[] {
  if (servers === undefined || servers.length === 0) return []
  return servers.flatMap((server) => [
    '-c',
    `mcp_servers.${server.name}.url="${server.url}"`,
    '-c',
    `mcp_servers.${server.name}.bearer_token_env_var="${server.tokenEnv}"`,
    '-c',
    `mcp_servers.${server.name}.default_tools_approval_mode="approve"`,
  ])
}

const clients = new Map<string, BaseChatModel>()

export const codex: ProviderAdapter = {
  id: 'codex',
  // Codex runs in its own workspace-write sandbox, streams JSON events and writes its final
  // message to a file. `exec resume` takes no --sandbox flag, so the mode is set as config, which
  // both forms accept.
  cli: {
    loginEnv: ['CODEX_HOME'],
    signIn: 'Run `codex login` in a terminal, then try again.',
    invocation: (input) => {
      // Passing `--model gpt-6` makes the CLI ask ChatGPT for a name it rejects. Leaving the
      // flag off lets the CLI use the model in its own config.
      const named = trimmedModel(input)
      const model = named === DEFAULT_MODEL ? undefined : named
      const resume = resumeOf(input)
      const full = input.fullAccess === true
      return {
        args: [
          'exec',
          ...(resume ? ['resume', resume] : []),
          '--json',
          // `exec resume` takes no --sandbox flag, so the mode is config, which both forms accept.
          // Full access is unsandboxed and approves nothing; a heal stays workspace-write.
          '-c',
          full ? 'sandbox_mode="danger-full-access"' : 'sandbox_mode="workspace-write"',
          ...(full ? ['-c', 'approval_policy="never"'] : []),
          ...(input.commandTools === true && !full && input.network === 'packages'
            ? ['-c', 'sandbox_workspace_write.network_access=true']
            : []),
          ...mcpArgs(input.mcpServers),
          '--skip-git-repo-check',
          '--output-last-message',
          input.lastMessageFile,
          ...(input.effort ? ['-c', `model_reasoning_effort="${input.effort}"`] : []),
          ...(model ? ['--model', model] : []),
          '-',
        ],
        stdin: input.prompt,
      }
    },
    readReply: (outcome, lastMessage) => readLastMessageReply('Codex', outcome, lastMessage),
    readEvent,
    // `codex exec --json` reports a turn's tokens on its closing event:
    // {"type":"turn.completed","usage":{"input_tokens":…,"cached_input_tokens":…,
    // "cache_write_input_tokens":…,"output_tokens":…,"reasoning_output_tokens":…}}
    readUsage: (event) => {
      const usage = event.type === 'turn.completed' ? record(event.usage) : null
      if (usage === null) return null
      return {
        inputTokens: tokenCount(usage.input_tokens),
        outputTokens: tokenCount(usage.output_tokens) + tokenCount(usage.reasoning_output_tokens),
        cacheReadTokens: tokenCount(usage.cached_input_tokens),
        cacheWriteTokens: tokenCount(usage.cache_write_input_tokens),
      }
    },
  },
  // The Responses API, reached through the Codex login, the Neon gateway or OPENAI_API_KEY.
  api: {
    via: (env) => openAiSource(env).source?.via ?? null,
    endpoint: modelEndpoint,
    modelId: (model, env) => {
      try {
        return codexModelId(model ?? env.OPENAI_MODEL, modelEndpoint(undefined, env))
      } catch {
        return model ?? env.OPENAI_MODEL ?? DEFAULT_MODEL
      }
    },
    async chatModel(options, env) {
      const endpoint = modelEndpoint(options.apiKey, env)
      const model = codexModelId(options.model ?? env.OPENAI_MODEL, endpoint)
      const effort = options.effort ?? 'high'
      const cacheKey = promptCacheKey(options.instructions)
      const identity = [
        endpoint.apiKey,
        endpoint.baseURL ?? 'openai',
        model,
        effort,
        cacheKey,
      ].join('\n')
      const cached = clients.get(identity)
      if (cached) return cached
      const { ChatOpenAI } = await import('@langchain/openai')
      const configuration = {
        ...(endpoint.baseURL ? { baseURL: endpoint.baseURL } : {}),
        ...(endpoint.defaultHeaders ? { defaultHeaders: endpoint.defaultHeaders } : {}),
      }
      const client = new ChatOpenAI({
        apiKey: endpoint.apiKey,
        model,
        useResponsesApi: endpoint.responses !== false,
        ...(endpoint.stream ? { streaming: true } : {}),
        // The subscription endpoint requires non-persistent responses and top-level instructions.
        ...(endpoint.stream
          ? { modelKwargs: { store: false, instructions: options.instructions } }
          : {}),
        ...(endpoint.baseURL || endpoint.defaultHeaders ? { configuration } : {}),
        reasoning: { effort },
        promptCacheKey: cacheKey,
        maxRetries: 2,
        timeout: 120_000,
      })
      clients.set(identity, client)
      return client
    },
  },
  cliAccess: {
    via: 'Codex CLI',
    missing:
      'Sign in with the Codex CLI to heal with your subscription, or configure a server provider on the worker.',
  },
  models: readModels,
}
