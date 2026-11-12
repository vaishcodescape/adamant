import { z } from 'zod'

export const TaskOutput = z.object({
  summary: z.string().min(1).max(16_000),
  patch: z.string().max(200_000).default(''),
})
export type TaskOutput = z.infer<typeof TaskOutput>

export const TaskSpec = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  prompt: z.string().min(1).max(16_000),
  dependsOn: z.array(z.string().max(64)).max(32).default([]),
  harness: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .default('deepagents'),
})
export type TaskSpec = z.infer<typeof TaskSpec>

export const WorkflowInput = z
  .object({
    repositoryId: z.uuid(),
    idempotencyKey: z.string().min(1).max(128),
    tasks: z.array(TaskSpec).min(1).max(32),
  })
  .superRefine(({ tasks }, ctx) => {
    const names = new Set(tasks.map((task) => task.name))
    if (names.size !== tasks.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate task name' })
    const visited = new Set<string>()
    const visiting = new Set<string>()
    const visit = (name: string): boolean => {
      if (visiting.has(name)) return false
      if (visited.has(name)) return true
      visiting.add(name)
      const task = tasks.find((task) => task.name === name)
      if (!task) return false
      for (const dependency of task.dependsOn) {
        if (!visit(dependency)) return false
      }
      visiting.delete(name)
      visited.add(name)
      return true
    }
    if (!tasks.every((task) => visit(task.name)))
      ctx.addIssue({ code: 'custom', message: 'Dependencies must exist and form an acyclic graph' })
  })
export type WorkflowInput = z.infer<typeof WorkflowInput>

export const Repository = z.object({
  id: z.uuid(),
  path: z.string(),
  maxAgents: z.number().int().min(1).max(16),
  paused: z.boolean().default(false),
})
export type Repository = z.infer<typeof Repository>

export const RepositorySettings = z
  .object({
    maxAgents: z.number().int().min(1).max(16).optional(),
    paused: z.boolean().optional(),
  })
  .refine(
    (value) => value.maxAgents !== undefined || value.paused !== undefined,
    'Supply maxAgents or paused',
  )
export type RepositorySettings = z.infer<typeof RepositorySettings>

export const Task = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  name: z.string(),
  prompt: z.string(),
  harness: z.string(),
  status: z.enum(['waiting', 'queued', 'running', 'succeeded', 'failed', 'cancelled']),
  attempt: z.number().int(),
  output: TaskOutput.nullable(),
  error: z.string().nullable(),
})
export type Task = z.infer<typeof Task>

export const Workflow = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  baseSha: z.string(),
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
})
export type Workflow = z.infer<typeof Workflow>

export interface TaskContext {
  task: Task
  workflow: Workflow
  repository: Repository
  dependencies: { name: string; output: TaskOutput }[]
  peers: { id: string; name: string }[]
  signal: AbortSignal
  sendMessage(recipientId: string, body: string): Promise<void>
  readMessages(): Promise<{ from: string; body: string }[]>
  audit(type: string, payload: Record<string, unknown>): Promise<void>
}

export interface AgentHarness {
  execute(context: TaskContext): Promise<TaskOutput>
}

export function repairWorkflow(repositoryId: string, prompt: string, idempotencyKey: string) {
  return WorkflowInput.parse({
    repositoryId,
    idempotencyKey,
    tasks: [
      {
        name: 'code-investigator',
        prompt: `Investigate the implementation and likely cause. ${prompt}`,
      },
      {
        name: 'test-investigator',
        prompt: `Investigate tests, edge cases and verification needed. ${prompt}`,
      },
      {
        name: 'integrator',
        prompt: `Use both investigations to propose the smallest complete unified diff. Explain what requires verification. ${prompt}`,
        dependsOn: ['code-investigator', 'test-investigator'],
      },
    ],
  })
}

const PERF_SCOPE = `Ignore tests, fixtures, generated, vendored and lock files. Report only problems you can show in code you read, each with file:line evidence, why it costs time or memory, the impact on users (critical, high, medium or low) and a specific fix. Do not report style, naming or speculative issues. Report at most 15. Do not produce a patch.`

/**
 * A read-only scan for performance problems: two agents look at different kinds of cost in
 * parallel, and a third merges, de-duplicates and ranks what they found into one report. The
 * report is JSON in the last task's summary, which `parsePerfReport` reads.
 */
export function performanceWorkflow(repositoryId: string, idempotencyKey: string) {
  return WorkflowInput.parse({
    repositoryId,
    idempotencyKey,
    tasks: [
      {
        name: 'perf-hot-paths',
        prompt: `Scan this repository for performance problems in computation: algorithmic complexity (nested loops over large collections, repeated work inside loops, quadratic string or array building), needless recomputation, expensive work on startup or on a UI or event-loop thread, re-render costs in UI code, and heavy imports on a hot path. ${PERF_SCOPE}`,
      },
      {
        name: 'perf-io',
        prompt: `Scan this repository for performance problems in I/O and resources: N+1 or unbounded database queries, queries without an index they need, sequential awaits that could run together, missing caching of repeated expensive reads, synchronous file or network calls, oversized payloads, unbounded memory growth or leaks, polling where events exist, and missing timeouts or limits. ${PERF_SCOPE}`,
      },
      {
        name: 'perf-ranker',
        dependsOn: ['perf-hot-paths', 'perf-io'],
        prompt: `Merge the two performance scans into one ranked report. Read both completely with read_dependency, re-check doubtful evidence in the code, drop duplicates and anything without file:line evidence, and order the rest by impact on users, worst first; within one impact put the cheapest fix first. Return in task_result an empty patch and, as the summary, only this JSON object and nothing else: {"findings":[{"title":"short name","impact":"critical|high|medium|low","category":"cpu|memory|io|network|database|rendering|startup|concurrency|other","file":"path/relative/to/repo","line":123,"evidence":"what the code does and why it is slow","fix":"the specific change","effort":"small|medium|large"}]} with at most 25 findings. Use an empty findings list when nothing qualifies.`,
      },
    ],
  })
}

export const AGENT_PROMPT_TASK = 'agent-prompt'

const AGENT_MODE_LEAD = {
  agent: 'Make the change the user asked for. Keep it the smallest complete edit.',
  plan: 'Investigate the checkout and return a concrete plan with file:line evidence and the exact changes you would make. Wait for approval before editing.',
  debug:
    'Reproduce the described bug from the code, find the cause with file:line evidence, and make the smallest fix. Do not weaken tests.',
  'multi-task':
    'Propose a split into parallel tasks, each with its own scope and a short prompt. Wait for confirmation before any of them run.',
} as const

/**
 * The body of one Agent composer turn. Plan, multi-task and supervised turns stay read-only so a
 * queued prompt cannot silently edit; other modes may edit the isolated snapshot only.
 */
export function composeAgentTaskPrompt(input: {
  text: string
  mode: keyof typeof AGENT_MODE_LEAD
  access: 'supervised' | 'auto_accept_edits' | 'full_access'
}): string {
  const text = input.text.trim().slice(0, 12_000)
  const readOnly =
    input.mode === 'plan' || input.mode === 'multi-task' || input.access === 'supervised'
  const accessLine = readOnly
    ? 'Do not edit files. Return the work as a written answer.'
    : input.access === 'full_access'
      ? 'You may edit files in this snapshot. The result is an unverified diff, not a published change.'
      : 'You may edit files in this snapshot. Do not run shell commands.'
  return [AGENT_MODE_LEAD[input.mode], accessLine, 'User request:', text].join('\n\n')
}

/** One composer prompt as a single local-host task on the chosen provider's harness. */
export function agentPromptWorkflow(input: {
  repositoryId: string
  idempotencyKey: string
  prompt: string
  provider: 'claude' | 'codex' | 'cursor' | 'deepagents'
}) {
  return WorkflowInput.parse({
    repositoryId: input.repositoryId,
    idempotencyKey: input.idempotencyKey,
    tasks: [
      {
        name: AGENT_PROMPT_TASK,
        prompt: input.prompt,
        harness: input.provider,
      },
    ],
  })
}

export const HostRequest = z.discriminatedUnion('method', [
  z.object({ method: z.literal('repositories') }),
  z.object({
    method: z.literal('register'),
    directory: z.string().min(1).max(4096),
    maxAgents: z.number().int().min(1).max(16).default(2),
  }),
  z.object({
    method: z.literal('configure'),
    repositoryId: z.uuid(),
    settings: RepositorySettings,
  }),
  z.object({ method: z.literal('status') }),
  z.object({ method: z.literal('start'), input: WorkflowInput }),
  z.object({
    method: z.literal('repair'),
    repositoryId: z.uuid(),
    prompt: z.string().min(1).max(12_000),
    idempotencyKey: z.string().min(1).max(128),
  }),
  z.object({ method: z.literal('workflows'), repositoryId: z.uuid() }),
  z.object({
    method: z.literal('snapshot'),
    runId: z.uuid(),
    after: z.number().int().min(0).default(0),
    includeOutputs: z.boolean().default(true),
  }),
  z.object({
    method: z.literal('task'),
    runId: z.uuid(),
    taskId: z.uuid(),
    offset: z.number().int().min(0).default(0),
    length: z.number().int().min(1).max(8000).default(8000),
  }),
  z.object({ method: z.literal('cancel'), runId: z.uuid() }),
])
