// Agent composer turns of a registered folder, run by the local repository host as one task on
// the chosen coding-agent CLI. The renderer names a folder and a queued message; main checks the
// folder is one the user added, finds or registers it with the host, and returns that turn.
import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import { PublicError } from '../../../contract/src/errors.ts'
import {
  isAgentAccessMode,
  isAgentMode,
  PROVIDER_IDS,
  type AgentPromptTurn,
  type ProviderId,
} from '@adamant/shared'
import {
  AGENT_PROMPT_TASK,
  HostRequest,
  Repository,
  Task,
  TaskOutput,
  Workflow,
  agentPromptWorkflow,
  composeAgentTaskPrompt,
} from '../../../server/orchestrator/contract.ts'
import { type LocalHostClient } from './local-host-client'
import { getWorkspaceFolder } from './workspace-files'

type Host = Pick<LocalHostClient, 'request'>

const SnapshotTask = z
  .object({
    name: z.string(),
    status: Task.shape.status,
    error: z.string().nullable().optional(),
    output: TaskOutput.nullable().optional(),
  })
  .loose()

const Snapshot = z.object({
  workflow: Workflow,
  tasks: z.array(SnapshotTask),
})

const MESSAGE_ID = z.uuid()

/** The run each folder's latest agent prompt is, once started. */
const latestByFolder = new Map<string, { runId: string; messageId: string }>()
const runByMessage = new Map<string, { folder: string; runId: string }>()

function call(host: Host, request: unknown): Promise<unknown> {
  return host.request(HostRequest.parse(request))
}

function isProviderId(value: unknown): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value)
}

async function listedFolder(value: unknown): Promise<string> {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw new PublicError('invalid', 'Add a folder before asking the agent.')
  }
  const folder = await getWorkspaceFolder(value)
  return folder.path
}

async function hostRepository(host: Host, folder: string, register: boolean) {
  const repositories = z.array(Repository).parse(await call(host, { method: 'repositories' }))
  const root = await realpath(folder).catch(() => folder)
  const known = repositories.find((repository) => [folder, root].includes(repository.path))
  if (known || !register) return known ?? null
  return Repository.parse(await call(host, { method: 'register', directory: folder }))
}

async function snapshot(host: Host, runId: string) {
  return Snapshot.parse(await call(host, { method: 'snapshot', runId, includeOutputs: true }))
}

function emptyTurn(): AgentPromptTurn {
  return {
    state: 'none',
    runId: null,
    messageId: null,
    summary: null,
    patch: null,
    error: null,
  }
}

function turnOf(found: z.infer<typeof Snapshot>, messageId: string | null): AgentPromptTurn {
  const task = found.tasks.find((entry) => entry.name === AGENT_PROMPT_TASK) ?? found.tasks[0]
  const state = found.workflow.status
  const failed = found.tasks.find((entry) => entry.status === 'failed')
  let error: string | null = null
  if (state === 'failed') error = failed?.error ?? 'The agent turn failed.'
  return {
    state,
    runId: found.workflow.id,
    messageId,
    summary: task?.output?.summary ?? null,
    patch: task?.output?.patch && task.output.patch.length > 0 ? task.output.patch : null,
    error,
  }
}

function mapUnknownHarness(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  if (message.startsWith('Unknown harness:')) {
    throw new PublicError(
      'misconfigured',
      'This coding provider is not set up on this machine. Install its CLI and sign in, or pick another provider.',
      { cause: error },
    )
  }
  if (message === 'Expected a full commit SHA') {
    throw new PublicError('invalid', 'This folder has no commit for the agent to work from.', {
      cause: error,
    })
  }
  throw error
}

export async function getAgentPrompt(
  host: Host,
  folderPath: unknown,
  messageId: unknown,
): Promise<AgentPromptTurn> {
  const folder = await listedFolder(folderPath)
  const requested =
    typeof messageId === 'string' && messageId.length > 0 ? MESSAGE_ID.parse(messageId) : null
  const byMessage = requested !== null ? runByMessage.get(requested) : undefined
  const latest = latestByFolder.get(folder)
  const mapped = byMessage ?? latest
  if (mapped === undefined) return emptyTurn()
  return turnOf(
    await snapshot(host, mapped.runId),
    byMessage !== undefined ? requested : (latest?.messageId ?? null),
  )
}

export async function startAgentPrompt(host: Host, input: unknown): Promise<AgentPromptTurn> {
  if (typeof input !== 'object' || input === null) {
    throw new PublicError('invalid', 'That prompt could not be sent.')
  }
  const request = input as Record<string, unknown>
  const folder = await listedFolder(request.folderPath)
  const messageId = MESSAGE_ID.parse(request.messageId)
  const text = typeof request.text === 'string' ? request.text.trim() : ''
  if (text.length === 0) throw new PublicError('invalid', 'Write a prompt first.')
  if (!isAgentMode(request.mode)) {
    throw new PublicError('invalid', 'That agent mode is not available.')
  }
  if (!isAgentAccessMode(request.access)) {
    throw new PublicError('invalid', 'That permission mode is not available.')
  }
  if (!isProviderId(request.provider)) {
    throw new PublicError('invalid', 'Pick a coding provider first.')
  }
  const mode = request.mode
  const access = request.access
  const provider = request.provider
  const current = latestByFolder.get(folder)
  if (current !== undefined) {
    const latest = await turnOf(await snapshot(host, current.runId), current.messageId)
    if (latest.state === 'running') return latest
  }
  const remembered = runByMessage.get(messageId)
  if (remembered !== undefined) {
    return turnOf(await snapshot(host, remembered.runId), messageId)
  }
  const repository = await hostRepository(host, folder, true)
  if (repository === null) {
    throw new PublicError('unavailable', 'The repository host could not take this folder.')
  }
  const prompt = composeAgentTaskPrompt({
    text,
    mode,
    access,
  })
  let started: z.infer<typeof Workflow>
  try {
    started = Workflow.parse(
      await call(host, {
        method: 'start',
        input: agentPromptWorkflow({
          repositoryId: repository.id,
          idempotencyKey: `agent:${messageId}`,
          prompt,
          provider,
        }),
      }),
    )
  } catch (error) {
    mapUnknownHarness(error)
  }
  const mapping = { folder, runId: started.id, messageId }
  latestByFolder.set(folder, mapping)
  runByMessage.set(messageId, mapping)
  return turnOf(await snapshot(host, started.id), messageId)
}

export async function cancelAgentPrompt(host: Host, folderPath: unknown): Promise<AgentPromptTurn> {
  const folder = await listedFolder(folderPath)
  const current = latestByFolder.get(folder)
  if (current === undefined) return emptyTurn()
  const latest = await turnOf(await snapshot(host, current.runId), current.messageId)
  if (latest.state !== 'running' || latest.runId === null) return latest
  await call(host, { method: 'cancel', runId: latest.runId })
  return turnOf(await snapshot(host, current.runId), current.messageId)
}
