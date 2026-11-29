// Agent composer turns of a registered folder, run by the local repository host as one task on
// the chosen coding-agent CLI. The renderer names a folder and a queued message; main checks the
// folder is one the user added, finds or registers it with the host, and returns that turn.
import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import {
  HealModelIdSchema,
  HealEffortSchema,
} from '../../../../packages/contract/src/heal-settings.ts'
import { PublicError } from '../../../../packages/contract/src/errors.ts'
import {
  isAgentAccessMode,
  isAgentMode,
  PROVIDER_IDS,
  type AgentPromptTurn,
  type AgentTaskRun,
  type ProviderId,
} from '@adamant/desktop-contract'
import {
  AGENT_PROMPT_TASK,
  MAX_PLAN_TASKS,
  HostRequest,
  Repository,
  Task,
  TaskOutput,
  Workflow,
  agentPromptWorkflow,
  agentTasksWorkflow,
  composeAgentTaskPrompt,
  parseTaskPlan,
  withoutSkipped,
  PromptContext,
  PromptHistory,
  type PlanTask,
} from '../../../../server/orchestrator/contract.ts'
import { type PromptAttachment } from '../../../../server/orchestrator/attachments.ts'
import { resolveAgentAttachments } from './agent-attachments'
import { type LocalHostClient } from './local-host-client'
import { getWorkspaceFolder } from './workspace-files'
import { loadFailedJobLogs } from './repository-activity.mjs'
import { expandPrompt } from './slash-commands'
import { assertWorkspaceEditor, runWorkspaceEdit } from './workspace-edit'

type Host = Pick<LocalHostClient, 'request'>

const SnapshotTask = z
  .object({
    name: z.string(),
    status: Task.shape.status,
    error: z.string().nullable().optional(),
    output: TaskOutput.nullable().optional(),
  })
  .loose()

const SnapshotEvent = z
  .object({
    sequence: z.number(),
    type: z.string(),
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .loose()

const Snapshot = z.object({
  workflow: Workflow,
  tasks: z.array(SnapshotTask),
  events: z.array(SnapshotEvent).default([]),
})

/** What the agent's own tools are called when they are shown to a person. */
const TOOL_LABELS: Readonly<Record<string, string>> = {
  list_files: 'Listed files',
  read_repo_file: 'Read a file',
  read_file: 'Read a file',
  search: 'Searched the code',
  grep: 'Searched the code',
  glob: 'Looked for files',
  write_todos: 'Updated its plan',
  write_file: 'Wrote a file',
  edit_file: 'Edited a file',
  try_patch: 'Tried a patch',
  read_messages: 'Read messages',
  send_message: 'Sent a message',
  // What the CLIs report, in the host's names for them.
  shell: 'Ran',
  execute: 'Ran',
  delete_file: 'Deleted a file',
  web: 'Looked something up',
  task: 'Delegated a subtask',
  mcp: 'Used an MCP tool',
  start_tool: 'Started a tool',
  call_tool: 'Used a tool',
  close_tool: 'Closed a tool',
}

/** Steps whose detail is the object of the sentence: "Ran pnpm test", not "Ran: pnpm test". */
const INLINE_DETAIL = new Set(['shell', 'execute'])

function stepsOf(events: z.infer<typeof Snapshot>['events']): AgentPromptTurn['steps'] {
  const steps: AgentPromptTurn['steps'] = []
  for (const event of events) {
    if (event.type !== 'agent.tool') continue
    const name = typeof event.payload?.name === 'string' ? event.payload.name : 'a tool'
    const detail =
      typeof event.payload?.detail === 'string' ? event.payload.detail.slice(0, 160) : null
    const label = TOOL_LABELS[name] ?? `Used ${name.replaceAll('_', ' ')}`
    steps.push({
      id: event.sequence,
      label:
        detail === null
          ? INLINE_DETAIL.has(name)
            ? 'Ran a command'
            : label
          : INLINE_DETAIL.has(name)
            ? `${label} ${detail}`
            : `${label}: ${detail}`,
      kind: name,
      detail,
      outcome: event.payload?.outcome === 'ok' ? 'ok' : 'error',
    })
  }
  return steps
}

const MESSAGE_ID = z.uuid()

function messageKey(folder: string, messageId: string): string {
  return JSON.stringify([folder, messageId])
}

const startingByFolder = new Map<string, Promise<AgentPromptTurn>>()

/** The run each folder's latest agent prompt is, once started. */
const latestByFolder = new Map<string, { runId: string; messageId: string }>()
const runByMessage = new Map<string, { folder: string; runId: string }>()
/** The plan each multi-task answer proposed. Confirming runs these, never tasks the renderer names. */
const planByMessage = new Map<string, PlanTask[]>()
/** The workflow a confirmed plan started, per message. */
const tasksByMessage = new Map<string, { folder: string; runId: string }>()
/** The repository facts each prompt was sent with, which its confirmed plan's tasks get too. */
const contextByMessage = new Map<string, PromptContext>()
/** The files each prompt was sent with, which its confirmed plan's tasks get too. */
const attachmentsByMessage = new Map<string, PromptAttachment[]>()

interface DirectEdit {
  folder: string
  messageId: string
  controller: AbortController
  turn: AgentPromptTurn
}

/** Agent and Debug turns that edit the opened folder. They are not host workflows. */
const directByMessage = new Map<string, DirectEdit>()

function copyTurn(turn: AgentPromptTurn): AgentPromptTurn {
  return { ...turn, steps: [...turn.steps] }
}

function runningDirect(folder: string): DirectEdit | undefined {
  for (const direct of directByMessage.values()) {
    if (direct.folder === folder && direct.turn.state === 'running') return direct
  }
  return undefined
}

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

async function snapshotOrNull(host: Host, runId: string) {
  try {
    return await snapshot(host, runId)
  } catch (error) {
    if (error instanceof Error && error.message === 'Workflow not found') return null
    throw error
  }
}

function emptyTurn(): AgentPromptTurn {
  return {
    state: 'none',
    runId: null,
    messageId: null,
    summary: null,
    patch: null,
    error: null,
    steps: [],
    plan: null,
  }
}

function turnOf(
  folder: string,
  found: z.infer<typeof Snapshot>,
  messageId: string | null,
): AgentPromptTurn {
  const task = found.tasks.find((entry) => entry.name === AGENT_PROMPT_TASK) ?? found.tasks[0]
  const state = found.workflow.status
  const failed = found.tasks.find((entry) => entry.status === 'failed')
  let error: string | null = null
  if (state === 'failed') error = failed?.error ?? 'The agent turn failed.'
  const summary = task?.output?.summary ?? null
  const plan = summary === null ? null : parseTaskPlan(summary)
  if (plan !== null && messageId !== null) planByMessage.set(messageKey(folder, messageId), plan)
  return {
    state,
    runId: found.workflow.id,
    messageId,
    plan,
    summary,
    patch: task?.output?.patch && task.output.patch.length > 0 ? task.output.patch : null,
    error,
    steps: stepsOf(found.events),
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
  const direct = requested === null ? undefined : directByMessage.get(messageKey(folder, requested))
  if (direct) return copyTurn(direct.turn)
  const byMessage = requested !== null ? runByMessage.get(messageKey(folder, requested)) : undefined
  const latest = latestByFolder.get(folder)
  const mapped = requested === null ? latest : byMessage
  if (mapped === undefined) return emptyTurn()
  const found = await snapshotOrNull(host, mapped.runId)
  if (found === null) {
    // The host no longer knows this run; forget it instead of failing on it forever.
    if (latestByFolder.get(folder)?.runId === mapped.runId) latestByFolder.delete(folder)
    if (requested !== null && byMessage !== undefined)
      runByMessage.delete(messageKey(folder, requested))
    return emptyTurn()
  }
  return turnOf(folder, found, byMessage !== undefined ? requested : (latest?.messageId ?? null))
}

const FAILURE_LOG_TIMEOUT_MS = 15_000

/**
 * The failing checks' job logs, read with the user's own `gh` login. Only runs of the folder's
 * own origin repository are read, the checked-out branch's first; anything slow or unreadable
 * gives '' so the prompt still goes.
 */
async function readFailureLogs(folder: string, context: PromptContext): Promise<string> {
  if (context.failingChecks.length === 0) return ''
  const remote = (await getWorkspaceFolder(folder).catch(() => null))?.remote ?? null
  const [owner, name] = remote?.split('/') ?? []
  if (owner === undefined || name === undefined) return ''
  const prefix = `/${owner}/${name}/actions/runs/`.toLowerCase()
  const runIds = [...context.failingChecks]
    .sort((a, b) => Number(b.branch === context.branch) - Number(a.branch === context.branch))
    .flatMap((check) => {
      const url = URL.parse(check.url)
      if (url?.origin !== 'https://github.com') return []
      const path = url.pathname.toLowerCase()
      return path.startsWith(prefix) ? (/^\d+/.exec(path.slice(prefix.length))?.[0] ?? []) : []
    })
  if (runIds.length === 0) return ''
  return Promise.race([
    loadFailedJobLogs(owner, name, runIds).catch(() => ''),
    new Promise<string>((resolve) => setTimeout(() => resolve(''), FAILURE_LOG_TIMEOUT_MS)),
  ])
}

export async function startAgentPrompt(host: Host, input: unknown): Promise<AgentPromptTurn> {
  if (typeof input !== 'object' || input === null) {
    throw new PublicError('invalid', 'That prompt could not be sent.')
  }
  const request = input as Record<string, unknown>
  const folder = await listedFolder(request.folderPath)
  // Recheck the active turn after any earlier submission to this workspace settles.
  while (startingByFolder.has(folder)) {
    await startingByFolder.get(folder)?.catch(() => undefined)
  }
  const starting = startInFolder(host, folder, request)
  startingByFolder.set(folder, starting)
  try {
    return await starting
  } finally {
    startingByFolder.delete(folder)
  }
}

async function startInFolder(host: Host, folder: string, request: Record<string, unknown>) {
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
  const selection = {
    ...(request.model === undefined || request.model === 'default'
      ? {}
      : { model: HealModelIdSchema.parse(request.model) }),
    ...(request.effort === undefined ? {} : { effort: HealEffortSchema.parse(request.effort) }),
  }
  if (request.provider === 'openrouter' && !selection.model)
    throw new PublicError('invalid', 'Choose an OpenRouter model first.')
  const mode = request.mode
  const access = request.access
  const provider = request.provider
  const editing = runningDirect(folder)
  if (editing) return copyTurn(editing.turn)
  const workspaceEdit = mode === 'agent' || mode === 'debug'
  try {
    const current = latestByFolder.get(folder)
    if (current !== undefined) {
      const found = await snapshotOrNull(host, current.runId)
      if (found === null) latestByFolder.delete(folder)
      else {
        const latest = turnOf(folder, found, current.messageId)
        if (latest.state === 'running') return latest
      }
    }
    const remembered = runByMessage.get(messageKey(folder, messageId))
    if (remembered !== undefined) {
      const found = await snapshotOrNull(host, remembered.runId)
      if (found !== null) return turnOf(folder, found, messageId)
      runByMessage.delete(messageKey(folder, messageId))
    }
  } catch (error) {
    // A stopped host must not block an edit of the folder the person has open.
    if (!workspaceEdit) throw error
  }
  // Facts and history come from the user's own app; anything malformed is left out, not fatal.
  const context = PromptContext.safeParse(request.context)
  const history = PromptHistory.safeParse(request.history)
  if (context.success) contextByMessage.set(messageKey(folder, messageId), context.data)
  // `/skill args` becomes the skill's instructions and the request, the same on every provider.
  const [expanded, failureLogs, attachments] = await Promise.all([
    expandPrompt(text, folder, provider),
    context.success ? readFailureLogs(folder, context.data) : Promise.resolve(''),
    // Ids only: which file each one is, and where it is kept, is main's to say.
    resolveAgentAttachments(request.attachments),
  ])
  if (attachments.length > 0) attachmentsByMessage.set(messageKey(folder, messageId), attachments)
  const prompt = composeAgentTaskPrompt({
    text: expanded.text,
    mode,
    access,
    context: context.success ? context.data : undefined,
    history: history.success ? history.data : undefined,
    failureLogs,
    attachments,
  })
  if (mode === 'agent' || mode === 'debug') {
    if (provider === 'openrouter') {
      throw new PublicError(
        'unavailable',
        'File changes in this folder need the Codex, Claude, or Cursor CLI. Plan can still answer without editing.',
      )
    }
    const binary = await assertWorkspaceEditor(provider, process.env)
    const controller = new AbortController()
    const turn: AgentPromptTurn = {
      state: 'running',
      runId: `workspace:${messageId}`,
      messageId,
      summary: null,
      patch: null,
      error: null,
      steps: [],
      plan: null,
    }
    directByMessage.set(messageKey(folder, messageId), {
      folder,
      messageId,
      controller,
      turn,
    })
    void runWorkspaceEdit({
      folder,
      prompt,
      mode,
      access,
      provider,
      binary,
      ...(selection.model === undefined ? {} : { model: selection.model }),
      ...(selection.effort === undefined ? {} : { effort: selection.effort }),
      signal: controller.signal,
      turn,
    })
    return copyTurn(turn)
  }
  const repository = await hostRepository(host, folder, true)
  if (repository === null) {
    throw new PublicError('unavailable', 'The repository host could not take this folder.')
  }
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
          ...selection,
        }),
      }),
    )
  } catch (error) {
    mapUnknownHarness(error)
  }
  const mapping = { folder, runId: started.id, messageId }
  latestByFolder.set(folder, mapping)
  runByMessage.set(messageKey(folder, messageId), mapping)
  return turnOf(folder, await snapshot(host, started.id), messageId)
}

export async function cancelAgentPrompt(
  host: Host,
  folderPath: unknown,
  messageId: unknown,
): Promise<AgentPromptTurn> {
  const folder = await listedFolder(folderPath)
  const id = MESSAGE_ID.parse(messageId)
  const direct = directByMessage.get(messageKey(folder, id))
  if (direct) {
    direct.controller.abort()
    if (direct.turn.state === 'running') direct.turn.state = 'cancelled'
    return copyTurn(direct.turn)
  }
  const current = runByMessage.get(messageKey(folder, id))
  if (current === undefined) return emptyTurn()
  const found = await snapshotOrNull(host, current.runId)
  if (found === null) return emptyTurn()
  if (found.workflow.status !== 'running') return turnOf(folder, found, id)
  await call(host, { method: 'cancel', runId: current.runId })
  return turnOf(folder, await snapshot(host, current.runId), id)
}

function taskRunOf(found: z.infer<typeof Snapshot>): AgentTaskRun {
  return {
    state: found.workflow.status,
    runId: found.workflow.id,
    tasks: found.tasks.map((task) => ({
      name: task.name,
      status: task.status,
      summary: task.output?.summary ?? null,
      patch: task.output?.patch && task.output.patch.length > 0 ? task.output.patch : null,
      error: task.error ?? null,
    })),
  }
}

const NO_TASKS: AgentTaskRun = { state: 'none', runId: null, tasks: [] }

/** Confirms the plan a multi-task answer proposed: its tasks run in parallel, each in a worktree. */
export async function startAgentTasks(host: Host, input: unknown): Promise<AgentTaskRun> {
  if (typeof input !== 'object' || input === null) {
    throw new PublicError('invalid', 'That plan could not be started.')
  }
  const request = input as Record<string, unknown>
  const folder = await listedFolder(request.folderPath)
  const messageId = MESSAGE_ID.parse(request.messageId)
  if (!isAgentAccessMode(request.access)) {
    throw new PublicError('invalid', 'That permission mode is not available.')
  }
  if (!isProviderId(request.provider)) {
    throw new PublicError('invalid', 'Pick a coding provider first.')
  }
  const started = tasksByMessage.get(messageKey(folder, messageId))
  if (started !== undefined) return taskRunOf(await snapshot(host, started.runId))
  const proposed = planByMessage.get(messageKey(folder, messageId))
  if (proposed === undefined)
    throw new PublicError('invalid', 'There is no plan to run for that message.')
  const skip = z
    .array(z.string().max(64))
    .max(MAX_PLAN_TASKS)
    .safeParse(request.skip ?? [])
  // Only a subset of what the agent proposed can run; the renderer never names new tasks.
  const plan = skip.success ? withoutSkipped(proposed, skip.data) : null
  if (plan === null) throw new PublicError('invalid', 'Choose at least one task from the plan.')
  const repository = await hostRepository(host, folder, true)
  if (repository === null) {
    throw new PublicError('unavailable', 'The repository host could not take this folder.')
  }
  let workflow: z.infer<typeof Workflow>
  try {
    workflow = Workflow.parse(
      await call(host, {
        method: 'start',
        input: agentTasksWorkflow({
          repositoryId: repository.id,
          idempotencyKey: `agent-tasks:${messageId}`,
          tasks: plan,
          access: request.access,
          provider: request.provider,
          ...(request.model === undefined || request.model === 'default'
            ? {}
            : { model: HealModelIdSchema.parse(request.model) }),
          ...(request.effort === undefined
            ? {}
            : { effort: HealEffortSchema.parse(request.effort) }),
          context: contextByMessage.get(messageKey(folder, messageId)),
          attachments: attachmentsByMessage.get(messageKey(folder, messageId)),
          review: request.review === true,
        }),
      }),
    )
  } catch (error) {
    mapUnknownHarness(error)
  }
  tasksByMessage.set(messageKey(folder, messageId), { folder, runId: workflow.id })
  return taskRunOf(await snapshot(host, workflow.id))
}

export async function getAgentTasks(
  host: Host,
  folderPath: unknown,
  messageId: unknown,
): Promise<AgentTaskRun> {
  const folder = await listedFolder(folderPath)
  const started = tasksByMessage.get(messageKey(folder, MESSAGE_ID.parse(messageId)))
  return started === undefined ? NO_TASKS : taskRunOf(await snapshot(host, started.runId))
}

export async function cancelAgentTasks(
  host: Host,
  folderPath: unknown,
  messageId: unknown,
): Promise<AgentTaskRun> {
  const folder = await listedFolder(folderPath)
  const started = tasksByMessage.get(messageKey(folder, MESSAGE_ID.parse(messageId)))
  if (started === undefined) return NO_TASKS
  const found = taskRunOf(await snapshot(host, started.runId))
  if (found.state !== 'running') return found
  await call(host, { method: 'cancel', runId: started.runId })
  return taskRunOf(await snapshot(host, started.runId))
}
