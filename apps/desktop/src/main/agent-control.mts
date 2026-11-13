// The app's own actions as tools an agent turn can call: heals, repositories and healing
// settings. Served as MCP over loopback HTTP, answered as plain JSON. The agent's CLI gets a URL
// and a token; the user's session never leaves main, which makes each call itself.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { type AddressInfo } from 'node:net'
import { z } from 'zod'
import {
  RepositoryHealSettingsSchema,
  type RepositoryHealSettings,
} from '../../../../packages/contract/src/heal-settings.ts'
import { CONTROL_ENV } from '../../../../server/agent/providers/control-env.ts'
import { redactText } from '../../../../server/shared/redact.ts'

export { CONTROL_ENV }

/** `read` tools only look. `full` is a turn the user gave full access, which may also change things. */
export type ControlScope = 'read' | 'full'

/** What the tools do, which main supplies from its API client. */
export interface ControlActions {
  listHeals(): Promise<unknown>
  getHeal(id: string): Promise<unknown>
  startHeal(input: { repositoryId: string; sourceSha: string }): Promise<unknown>
  stopHeal(id: string): Promise<unknown>
  resumeHeal(id: string): Promise<unknown>
  listRepositories(): Promise<unknown>
  repositoryActivity(repositoryId: string): Promise<unknown>
  healingSettings(): Promise<unknown>
  setHealingSettings(repositoryId: string, settings: RepositoryHealSettings): Promise<unknown>
  stopAllHealing(): Promise<unknown>
  settings(): Promise<unknown>
  setAutoMerge(enabled: boolean): Promise<unknown>
}

interface ControlTool {
  readonly name: string
  readonly description: string
  readonly scope: ControlScope
  readonly input: z.ZodType
  run(actions: ControlActions, input: unknown): Promise<unknown>
}

function tool<Input extends z.ZodType>(definition: {
  name: string
  description: string
  scope: ControlScope
  input: Input
  run: (actions: ControlActions, input: z.infer<Input>) => Promise<unknown>
}): ControlTool {
  return {
    ...definition,
    run: (actions, input) => definition.run(actions, definition.input.parse(input)),
  }
}

const Id = z.string().min(1).max(200)
const NoInput = z.object({})
const HealId = z.object({ id: Id.describe('The heal id, from list_heals.') })
const RepositoryId = Id.describe('The repository id, from list_repositories.')
const MAX_LISTED_HEALS = 50

export const CONTROL_TOOLS: readonly ControlTool[] = [
  tool({
    name: 'list_heals',
    description: `The user's ${String(MAX_LISTED_HEALS)} most recent heals: id, repository, commit, status and why a failed one stopped.`,
    scope: 'read',
    input: NoInput,
    run: async (actions) => {
      const heals = await actions.listHeals()
      return Array.isArray(heals) ? heals.slice(0, MAX_LISTED_HEALS) : heals
    },
  }),
  tool({
    name: 'get_heal',
    description: 'One heal in full: its steps, attempts, errors and pull request.',
    scope: 'read',
    input: HealId,
    run: (actions, { id }) => actions.getHeal(id),
  }),
  tool({
    name: 'list_repositories',
    description: 'The repositories connected to Adamant, with their ids.',
    scope: 'read',
    input: NoInput,
    run: (actions) => actions.listRepositories(),
  }),
  tool({
    name: 'get_repository_activity',
    description:
      "A connected repository's recent GitHub Actions runs, commits and open pull requests.",
    scope: 'read',
    input: z.object({ repositoryId: RepositoryId }),
    run: (actions, { repositoryId }) => actions.repositoryActivity(repositoryId),
  }),
  tool({
    name: 'get_healing_settings',
    description:
      'Per repository: whether automatic healing is on, its model choice and daily limit.',
    scope: 'read',
    input: NoInput,
    run: (actions) => actions.healingSettings(),
  }),
  tool({
    name: 'get_settings',
    description: "The user's Adamant settings, such as whether a passing heal is merged.",
    scope: 'read',
    input: NoInput,
    run: (actions) => actions.settings(),
  }),
  tool({
    name: 'start_heal',
    description: 'Starts a heal of a failing commit in a connected repository.',
    scope: 'full',
    input: z.object({
      repositoryId: RepositoryId,
      sourceSha: z
        .string()
        .regex(/^[0-9a-fA-F]{40}$/)
        .describe('The full 40-character SHA of the failing commit.'),
    }),
    run: (actions, { repositoryId, sourceSha }) =>
      actions.startHeal({ repositoryId, sourceSha: sourceSha.toLowerCase() }),
  }),
  tool({
    name: 'resume_heal',
    description:
      'Retries a stopped or failed heal as the same run, carrying on from where it left off.',
    scope: 'full',
    input: HealId,
    run: (actions, { id }) => actions.resumeHeal(id),
  }),
  tool({
    name: 'stop_heal',
    description: 'Stops a queued or running heal.',
    scope: 'full',
    input: HealId,
    run: (actions, { id }) => actions.stopHeal(id),
  }),
  tool({
    name: 'set_healing_settings',
    description:
      "Replaces one repository's healing settings. Read them first and send every field back.",
    scope: 'full',
    input: z.object({ repositoryId: RepositoryId, settings: RepositoryHealSettingsSchema }),
    run: (actions, { repositoryId, settings }) =>
      actions.setHealingSettings(repositoryId, settings),
  }),
  tool({
    name: 'stop_all_healing',
    description: 'Turns automatic healing off for every repository the user manages.',
    scope: 'full',
    input: NoInput,
    run: (actions) => actions.stopAllHealing(),
  }),
  tool({
    name: 'set_auto_merge',
    description: 'Sets whether Adamant merges a heal whose fix passed its checks.',
    scope: 'full',
    input: z.object({ enabled: z.boolean() }),
    run: (actions, { enabled }) => actions.setAutoMerge(enabled),
  }),
]

const READ_ONLY_NOTE =
  'This turn is read-only: starting, stopping or retrying a heal and changing settings need the user to choose Full access in the composer.'

const instructions = (scope: ControlScope): string =>
  `Adamant's own state and actions. Use these instead of telling the user to click something in the app.${scope === 'full' ? '' : ` ${READ_ONLY_NOTE}`}`

// The revisions this answers to; a client asking for another is offered the newest.
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_RESULT_CHARS = 60_000

const RpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})

const rpcError = (id: string | number | null, code: number, message: string) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code, message },
})

/** What went wrong, in words safe to hand a model: no stack, no secret, bounded. */
function failureText(error: unknown): string {
  if (error instanceof z.ZodError) {
    return `Invalid arguments: ${error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ')}`
  }
  return redactText(error instanceof Error ? error.message : 'The action failed.').slice(0, 1000)
}

/**
 * Answers one JSON-RPC message of the MCP tool protocol. A notification gets null. A tool that
 * fails answers with `isError`, which the model reads, not a protocol error.
 */
export async function answerControlRpc(
  message: unknown,
  scope: ControlScope,
  actions: ControlActions,
): Promise<object | null> {
  const parsed = RpcRequest.safeParse(message)
  if (!parsed.success) return rpcError(null, -32600, 'Invalid request')
  const { id, method, params } = parsed.data
  if (id === undefined) return null
  const result = (value: unknown) => ({ jsonrpc: '2.0' as const, id, result: value })
  const offered = CONTROL_TOOLS.filter((entry) => scope === 'full' || entry.scope === 'read')

  switch (method) {
    case 'initialize': {
      const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
      return result({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'adamant', version: '1.0.0' },
        instructions: instructions(scope),
      })
    }
    case 'ping':
      return result({})
    case 'tools/list':
      return result({
        tools: offered.map((entry) => ({
          name: entry.name,
          description: entry.description,
          inputSchema: z.toJSONSchema(entry.input),
        })),
      })
    case 'tools/call': {
      const name = typeof params?.name === 'string' ? params.name : ''
      const found = CONTROL_TOOLS.find((entry) => entry.name === name)
      if (found === undefined) return rpcError(id, -32602, `Unknown tool: ${name.slice(0, 100)}`)
      const text = (value: string, isError: boolean) =>
        result({ content: [{ type: 'text', text: value }], ...(isError ? { isError } : {}) })
      if (!offered.includes(found)) return text(READ_ONLY_NOTE, true)
      try {
        const output = await found.run(actions, params?.arguments ?? {})
        const json = JSON.stringify(output ?? null)
        return text(
          json.length > MAX_RESULT_CHARS ? `${json.slice(0, MAX_RESULT_CHARS)}… (cut)` : json,
          false,
        )
      } catch (error) {
        return text(failureText(error), true)
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method.slice(0, 100)}`)
  }
}

export interface AgentControl {
  /** What the repository host is started with, so its CLIs can be pointed here. */
  readonly env: Record<string, string>
  close(): Promise<void>
}

const MAX_BODY_BYTES = 1_000_000

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Starts the control server on a loopback port of the system's choosing. Two tokens, made here
 * and held in memory only: one for a turn that may look, one for a turn that may also act.
 */
export async function startAgentControl(actions: ControlActions): Promise<AgentControl> {
  const tokens = {
    read: randomBytes(32).toString('base64url'),
    full: randomBytes(32).toString('base64url'),
  }
  let hosts = new Set<string>()

  const reply = (response: ServerResponse, status: number, body?: object): void => {
    if (body === undefined) {
      response.writeHead(status).end()
      return
    }
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  }

  const server = createServer((request, response) => {
    void (async () => {
      // A web page can reach loopback. It sends an Origin, or reaches here by a rebound name.
      if (request.headers.origin !== undefined || !hosts.has(request.headers.host ?? '')) {
        reply(response, 403)
        return
      }
      if (new URL(request.url ?? '/', 'http://localhost').pathname !== '/mcp') {
        reply(response, 404)
        return
      }
      const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      const scope: ControlScope | null = same(bearer, tokens.full)
        ? 'full'
        : same(bearer, tokens.read)
          ? 'read'
          : null
      if (scope === null) {
        reply(response, 401)
        return
      }
      // No stream is offered, so there is nothing to open or to end.
      if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      let message: unknown
      try {
        message = JSON.parse(await readBody(request))
      } catch {
        reply(response, 400, rpcError(null, -32700, 'Parse error'))
        return
      }
      const answer = await answerControlRpc(message, scope, actions)
      if (answer === null) reply(response, 202)
      else reply(response, 200, answer)
    })().catch(() => {
      if (!response.headersSent) reply(response, 500)
      else response.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  hosts = new Set([`127.0.0.1:${String(port)}`, `localhost:${String(port)}`])
  return {
    env: {
      [CONTROL_ENV.url]: `http://127.0.0.1:${String(port)}/mcp`,
      [CONTROL_ENV.readToken]: tokens.read,
      [CONTROL_ENV.fullToken]: tokens.full,
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
