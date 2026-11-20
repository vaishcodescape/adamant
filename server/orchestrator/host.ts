import { defaultTaskHarnesses } from './harnesses.ts'
import { repairWorkflow, HostRequest, type AgentHarness } from './contract.ts'
import { repositoryHead, repositoryRoot } from './repository.ts'
import { RepositoryOrchestrator } from './runtime.ts'
import { PostgresStore } from './store.ts'

export interface LocalHostOptions {
  databaseUrl: string
  directUrl: string
  hostId: string
  userId?: string
  workspaceRoot: string
  maxAgents?: number
  taskTimeoutMs?: number
  /** Trusted host extensions, never accepted from an IPC or transport request. */
  harnesses?: ReadonlyMap<string, AgentHarness>
  onError?: (error: unknown) => void
}

export async function createLocalHost(options: LocalHostOptions) {
  const store = await PostgresStore.open(options)
  let runtime: RepositoryOrchestrator
  try {
    runtime = new RepositoryOrchestrator(
      store,
      options.harnesses ?? defaultTaskHarnesses(options.workspaceRoot),
      {
        ...(options.onError ? { onError: options.onError } : {}),
        ...(options.maxAgents === undefined ? {} : { maxAgents: options.maxAgents }),
        ...(options.taskTimeoutMs === undefined ? {} : { taskTimeoutMs: options.taskTimeoutMs }),
      },
    )
  } catch (error) {
    await store.close()
    throw error
  }
  const lifecycle = new AbortController()
  const inFlight = new Set<Promise<unknown>>()
  let closing = false
  let stopped: Promise<void> | undefined
  runtime.wake()

  const handle = async (input: unknown): Promise<unknown> => {
    const request = HostRequest.parse(input)
    switch (request.method) {
      case 'status':
        return { ...(await store.status()), ...runtime.status() }
      case 'repositories':
        return store.repositories()
      case 'configure': {
        const repository = await store.configureRepository(request.repositoryId, request.settings)
        runtime.wake()
        return repository
      }
      case 'register': {
        const root = await repositoryRoot(request.directory, lifecycle.signal)
        lifecycle.signal.throwIfAborted()
        return store.registerRepository(root, request.maxAgents)
      }
      case 'repair': {
        const repository = await store.repository(request.repositoryId)
        const sha = await repositoryHead(repository.path, lifecycle.signal)
        lifecycle.signal.throwIfAborted()
        return runtime.start(
          repairWorkflow(repository.id, request.prompt, request.idempotencyKey),
          sha,
        )
      }
      case 'start': {
        const repository = await store.repository(request.input.repositoryId)
        const sha = await repositoryHead(repository.path, lifecycle.signal)
        lifecycle.signal.throwIfAborted()
        return runtime.start(request.input, sha)
      }
      case 'workflows':
        return store.workflows(request.repositoryId)
      case 'latestWorkflow':
        return store.latestWorkflow(request.repositoryId, request.keyPrefix)
      case 'summary':
        return store.summary(request.runId, request.outputsOf)
      case 'snapshot': {
        const events = await store.events(request.runId, request.after)
        return {
          workflow: await store.workflow(request.runId),
          tasks: request.includeOutputs
            ? await store.tasks(request.runId)
            : await store.taskMetadata(request.runId),
          events,
          nextSequence: events.at(-1)?.sequence ?? request.after,
        }
      }
      case 'task':
        return store.taskOutput(request.runId, request.taskId, request.offset, request.length)
      case 'cancel':
        await runtime.cancel(request.runId)
        return { cancelled: true }
    }
  }

  return {
    async request(input: unknown): Promise<unknown> {
      if (closing) throw new Error('Repository host is stopping')
      const operation = handle(input)
      inFlight.add(operation)
      try {
        return await operation
      } finally {
        inFlight.delete(operation)
      }
    },
    stop(): Promise<void> {
      if (stopped) return stopped
      closing = true
      runtime.haltAdmission()
      stopped = Promise.resolve().then(async () => {
        lifecycle.abort(new Error('Repository host is stopping'))
        await runtime.stop()
        await Promise.allSettled([...inFlight])
        await store.close()
      })
      return stopped
    },
  }
}

export type LocalHost = Awaited<ReturnType<typeof createLocalHost>>
