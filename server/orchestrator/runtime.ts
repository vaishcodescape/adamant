import { type AgentHarness, type Task, WorkflowInput, TaskOutput } from './contract.ts'
import { type OrchestratorStore, type ClaimedTask } from './store.ts'
import {
  isUnsupportedAccountModel,
  ProvidersLimitedError,
  ProviderUnavailableError,
} from '../agent/providers/limits.ts'
import { PublicError } from '../../packages/contract/src/errors.ts'

/**
 * Whether another attempt could end differently. A run that stalled, ran out of its time, was
 * cancelled, or could not run at all (no login, no CLI) fails the same way again, and a retry
 * only makes a person wait through it two more times. Other failures, such as a dropped
 * connection to a model API, are retried.
 */
export function isRetryable(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return false
  if (error instanceof ProviderUnavailableError || error instanceof PublicError) return false
  if (isUnsupportedAccountModel(error)) return false
  const message = error instanceof Error ? error.message : ''
  return !/stopped making progress|did not finish in time|timed out/i.test(message)
}

/** Durable scheduling belongs to Adamant; a harness executes one bounded task. */
export class RepositoryOrchestrator {
  private active = new Map<
    string,
    { task: ClaimedTask; controller: AbortController; done: Promise<void> }
  >()
  private scheduling: Promise<void> | undefined
  private reschedule = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  readonly store: OrchestratorStore
  private harnesses: ReadonlyMap<string, AgentHarness>
  private options: {
    maxAgents?: number
    taskTimeoutMs?: number
    onError?: (error: unknown) => void
  }
  constructor(
    store: OrchestratorStore,
    harnesses: ReadonlyMap<string, AgentHarness>,
    options: {
      maxAgents?: number
      taskTimeoutMs?: number
      onError?: (error: unknown) => void
    } = {},
  ) {
    this.store = store
    this.harnesses = harnesses
    this.options = options
    if (
      !Number.isInteger(options.maxAgents ?? 4) ||
      (options.maxAgents ?? 4) < 1 ||
      (options.maxAgents ?? 4) > 32
    )
      throw new Error('maxAgents must be 1 to 32')
    if (
      !Number.isInteger(options.taskTimeoutMs ?? 300_000) ||
      (options.taskTimeoutMs ?? 300_000) < 1
    )
      throw new Error('taskTimeoutMs must be positive')
  }
  async start(input: unknown, baseSha: string) {
    if (this.stopped) throw new Error('Orchestrator is stopping')
    const parsed = WorkflowInput.parse(input)
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseSha))
      throw new Error('Expected a full commit SHA')
    for (const task of parsed.tasks)
      if (!this.harnesses.has(task.harness)) throw new Error(`Unknown harness: ${task.harness}`)
    const workflow = await this.store.start(parsed, baseSha)
    this.wake()
    return workflow
  }
  wake() {
    if (this.stopped) return
    if (this.scheduling) {
      this.reschedule = true
      return
    }
    this.scheduling = Promise.resolve()
      .then(() => this.schedule())
      .catch((error: unknown) => this.options.onError?.(error))
      .finally(() => {
        this.scheduling = undefined
        if (this.reschedule) {
          this.reschedule = false
          this.wake()
        }
      })
  }
  private async schedule() {
    clearTimeout(this.timer)
    while (!this.stopped && this.active.size < (this.options.maxAgents ?? 4)) {
      const counts = new Map<string, number>()
      for (const { task } of this.active.values())
        counts.set(task.repositoryId, (counts.get(task.repositoryId) ?? 0) + 1)
      const limits = await Promise.all(
        [...counts].map(async ([id, count]) => ({
          id,
          blocked: count >= (await this.store.repository(id)).maxAgents,
        })),
      )
      if (this.stopped) return
      const task = await this.store.claim(
        this.options.maxAgents ?? 4,
        Date.now(),
        limits.filter((entry) => entry.blocked).map((entry) => entry.id),
      )
      if (!task) break
      if (this.stopped) {
        await this.store.interrupt(task)
        return
      }
      this.launch(task)
    }
    if (this.stopped) return
    const at = await this.store.nextWake()
    if (!this.stopped && at !== null)
      this.timer = setTimeout(() => this.wake(), Math.max(1, at - Date.now()))
  }
  status() {
    return { activeExecutions: this.active.size, maxAgents: this.options.maxAgents ?? 4 }
  }
  async cancel(runId: string) {
    await this.store.cancel(runId)
    await this.abortCancelled()
    this.wake()
  }
  private async abortCancelled() {
    await Promise.all(
      [...this.active.values()].map(async (entry) => {
        if ((await this.store.workflow(entry.task.runId)).status !== 'running')
          entry.controller.abort()
      }),
    )
  }
  private launch(task: ClaimedTask) {
    const controller = new AbortController()
    // A CLI harness edits, installs and runs tests; the host default is sized for a model loop.
    const budget = Math.max(
      this.options.taskTimeoutMs ?? 300_000,
      this.harnesses.get(task.harness)?.timeoutMs ?? 0,
    )
    const timeout = setTimeout(
      () =>
        controller.abort(
          new Error(`Agent task timed out after ${String(Math.round(budget / 60_000))} minutes`),
        ),
      budget,
    )
    const done = this.execute(task, controller.signal).finally(async () => {
      clearTimeout(timeout)
      this.active.delete(task.id)
      await this.abortCancelled()
      this.wake()
    })
    this.active.set(task.id, { task, controller, done })
    void done.catch((error: unknown) => this.options.onError?.(error))
  }
  private async execute(task: Task, signal: AbortSignal) {
    const startedAt = Date.now()
    try {
      const harness = this.harnesses.get(task.harness)
      if (!harness) throw new Error(`Unknown harness: ${task.harness}`)
      const workflow = await this.store.workflow(task.runId)
      if (workflow.status !== 'running') return
      const [repository, dependencies, peers] = await Promise.all([
        this.store.repository(workflow.repositoryId),
        this.store.dependencies(task.id),
        this.store.taskMetadata(task.runId),
      ])
      signal.throwIfAborted()
      const output = await harness.execute({
        task,
        workflow,
        signal,
        repository,
        dependencies,
        peers: peers.filter((peer) => peer.id !== task.id).map(({ id, name }) => ({ id, name })),
        sendMessage: (recipientId, body) => this.store.sendMessage(task, recipientId, body),
        readMessages: () => this.store.messages(task.id),
        audit: (type, payload) => this.store.audit(task.runId, task.id, type, payload),
      })
      signal.throwIfAborted()
      await this.store.finish(task, TaskOutput.parse(output))
    } catch (error) {
      if (this.stopped) await this.store.interrupt(task)
      else if (error instanceof ProvidersLimitedError && isRetryable(error, signal))
        await this.store.fail(task, error, Date.now(), error.resumeAt.getTime())
      // An aborted turn is not limited: retrying it would run cancelled or timed-out work again.
      else await this.store.fail(task, error, Date.now(), undefined, isRetryable(error, signal))
    } finally {
      // The duration row is bookkeeping. Failing it used to reject the task and, through the
      // host's error hook, exit the process so later prompts died with it.
      await this.store
        .audit(task.runId, task.id, 'agent.duration', {
          durationMs: Date.now() - startedAt,
        })
        .catch(() => undefined)
    }
  }
  /** Halt admission synchronously, including an already queued scheduler wake. */
  haltAdmission() {
    this.stopped = true
    clearTimeout(this.timer)
  }
  async stop() {
    this.haltAdmission()
    for (const { controller } of this.active.values())
      controller.abort(new Error('Repository host stopping'))
    await this.scheduling
    await Promise.allSettled([...this.active.values()].map(({ done }) => done))
  }
}
