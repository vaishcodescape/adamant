import { HealModelIdSchema, PROVIDER_DEFINITIONS, type HealModelOption } from '@adamant/contract'
import { type ModelContext, type ProviderAdapter } from '../adapter.ts'
import {
  cliEnvironmentFor,
  readJsonReply,
  resumeOf,
  trimmedModel,
  type CliMcpServer,
} from '../cli.ts'
import { argumentOf, contentTodo, planOf, record, toolName } from '../cli-events.ts'

/**
 * Cursor's agent reads this from the project. The heal keeps shell denied. A workspace turn
 * allows shell inside Cursor's sandbox, and the file is removed before the diff is taken.
 */
export const CURSOR_PERMISSIONS_FILE = '.cursor/cli.json'
export const CURSOR_PERMISSIONS = JSON.stringify({
  permissions: { allow: ['Read(**)', 'Write(**)'], deny: ['Shell(*)'] },
})
export const CURSOR_SANDBOX_PERMISSIONS = JSON.stringify({
  permissions: { allow: ['Read(**)', 'Write(**)', 'Shell(*)'] },
})
export const CURSOR_MCP_FILE = '.cursor/mcp.json'

/** The token stays an env reference. Cursor expands `${env:NAME}` when it reads this file. */
function mcpFile(servers: readonly CliMcpServer[]): string {
  const mcpServers: Record<string, unknown> = {}
  for (const server of servers) {
    mcpServers[server.name] = {
      url: server.url,
      headers: { Authorization: `Bearer \${env:${server.tokenEnv}}` },
    }
  }
  return JSON.stringify({ mcpServers })
}

/** Cursor runs on an API key only, never on a `cursor-agent login` left on the machine. */
const API_KEY_ENV = 'CURSOR_API_KEY'
const LOGIN_ENV = [API_KEY_ENV]

/** Cursor's tool-call keys (`shellToolCall`…) in the app's words. */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  readtoolcall: 'read_file',
  writetoolcall: 'write_file',
  edittoolcall: 'edit_file',
  deletetoolcall: 'delete_file',
  shelltoolcall: 'shell',
  greptoolcall: 'grep',
  globtoolcall: 'glob',
  lstoolcall: 'list_files',
  updatetodostoolcall: 'write_todos',
}

const MODELS_TTL_MS = 10 * 60_000
// eslint-disable-next-line no-control-regex -- stripping them is the point
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const modelCache = new Map<string, { at: number; models: HealModelOption[] }>()

/**
 * `cursor-agent models` prints `id - Display name (current, default)` under "Available models".
 * Cursor offers models from many vendors; effort is part of a model's id there, not a setting.
 */
export function parseCursorModels(output: string): HealModelOption[] {
  const lines = output.replace(ANSI, '').split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === 'Available models')
  if (start < 0) return []
  const models: HealModelOption[] = []
  for (const raw of lines.slice(start + 1, start + 200)) {
    const line = raw.trim()
    if (line.length === 0) continue
    if (line.startsWith('Tip:')) break
    const match =
      /^(\S+)(?:\s+-\s+(.+?))?(?:\s+\((?:current|default)(?:,\s*(?:current|default))?\))?$/.exec(
        line,
      )
    const id = HealModelIdSchema.safeParse(match?.[1])
    if (!id.success || id.data === 'default') continue
    models.push({ id: id.data, label: match?.[2]?.trim() || id.data, efforts: [] })
  }
  return models.slice(0, 100)
}

async function readModels({ binary, env, runner }: ModelContext): Promise<HealModelOption[]> {
  const key = env[API_KEY_ENV]
  if (binary === null || !key) return []
  // A different key can be a different plan, with different models.
  const cacheKey = `${binary}\n${key}`
  const cached = modelCache.get(cacheKey)
  if (cached && Date.now() - cached.at < MODELS_TTL_MS) return cached.models
  let models: HealModelOption[] = []
  try {
    const outcome = await runner({
      binary,
      args: ['models'],
      cwd: env.HOME ?? process.cwd(),
      env: cliEnvironmentFor(LOGIN_ENV, env),
      stdin: null,
      timeoutMs: 15_000,
    })
    if (outcome.code === 0) models = parseCursorModels(outcome.stdout)
  } catch {
    // The CLI's own default still runs a heal; the list is a convenience.
  }
  // An empty answer is not kept, so a key that just started working lists its models at once.
  if (models.length > 0) modelCache.set(cacheKey, { at: Date.now(), models })
  return models
}

export const cursor: ProviderAdapter = {
  id: 'cursor',
  // Cursor streams JSON events and puts effort in the model's id, so it takes none.
  // --trust answers the workspace prompt a fresh checkout gets. --force is only paired with the
  // sandbox, so a command runs there instead of waiting for an approval nobody can give.
  cli: {
    loginEnv: LOGIN_ENV,
    requiredEnv: API_KEY_ENV,
    signIn: 'Add a Cursor API key (CURSOR_API_KEY), then try again.',
    invocation: (input) => {
      const model = trimmedModel(input)
      const resume = resumeOf(input)
      const full = input.fullAccess === true
      const mcp = input.mcpServers !== undefined && input.mcpServers.length > 0
      return {
        args: [
          '-p',
          '--output-format',
          'stream-json',
          '--trust',
          '--sandbox',
          full ? 'disabled' : 'enabled',
          ...(resume ? ['--resume', resume] : []),
          // --force allows commands unless the permissions file denies them. Full access pairs it
          // with the sandbox off; a workspace turn pairs it with the sandbox on.
          ...(full || input.commandTools === true || input.fileEdits === true ? ['--force'] : []),
          ...(mcp ? ['--approve-mcps'] : []),
          ...(model ? ['--model', model] : []),
          input.prompt,
        ],
        stdin: null,
      }
    },
    readReply: (outcome) => readJsonReply('Cursor', outcome),
    // Cursor's account keeps its usage behind the editor's session, out of an API key's reach, so
    // the final event's counts are the only reading of what a run spent.
    readUsage: (event) => {
      const usage = event.type === 'result' ? record(event.usage) : null
      if (usage === null) return null
      const tokens = (name: string): number => {
        const value = usage[name]
        return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
      }
      return {
        inputTokens: tokens('inputTokens'),
        outputTokens: tokens('outputTokens') + tokens('reasoningTokens'),
        cacheReadTokens: tokens('cacheReadTokens'),
        cacheWriteTokens: tokens('cacheWriteTokens'),
      }
    },
    // Each call is reported once, when it completes, with its result in the same event.
    readEvent: (event, context) => {
      const events = context.session(event.session_id)
      if (event.type !== 'tool_call') return events
      const call = record(event.tool_call)
      const key = call === null ? undefined : Object.keys(call)[0]
      if (call === null || key === undefined) return events
      const body = record(call[key])
      const args = record(body?.args)
      const name = toolName(key, TOOL_NAMES)
      if (event.subtype === 'started' && name === 'write_todos') {
        const todos = planOf(args?.todos, contentTodo)
        if (todos !== null) events.push({ kind: 'plan', todos })
      }
      if (event.subtype !== 'completed' || name === 'write_todos') return events
      const result = record(body?.result)
      const ok =
        result === null ||
        (result.error === undefined &&
          result.failure === undefined &&
          result.rejected === undefined)
      events.push({ kind: 'step', name, detail: context.detail(argumentOf(args)), ok })
      return events
    },
    checkoutFiles: (input) => [
      {
        path: CURSOR_PERMISSIONS_FILE,
        content:
          input.fullAccess || input.commandTools ? CURSOR_SANDBOX_PERMISSIONS : CURSOR_PERMISSIONS,
      },
      ...(input.mcpServers === undefined || input.mcpServers.length === 0
        ? []
        : [{ path: CURSOR_MCP_FILE, content: mcpFile(input.mcpServers) }]),
    ],
  },
  // Cursor has no model API a worker could call; it runs through its CLI only.
  api: null,
  cliAccess: {
    via: 'Cursor API key',
    missing: `Install the Cursor CLI (${PROVIDER_DEFINITIONS.cursor.binary}) and set ${API_KEY_ENV} to heal with Cursor.`,
  },
  models: readModels,
}
