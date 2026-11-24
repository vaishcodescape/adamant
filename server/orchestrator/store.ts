import { randomUUID, createHash } from 'node:crypto'
import { publicMessage } from '@adamant/contract'
import { Pool, Client, type PoolClient } from 'pg'
import { z } from 'zod'
import { redact, redactText } from '../agent/recorder.ts'
import {
  Repository,
  RepositorySettings,
  Task,
  TaskOutput,
  Workflow,
  WorkflowInput,
  WorkflowSummary,
} from './contract.ts'

const MAX_ATTEMPTS = 3
const REPO = `r.id, r.path, r.max_agents AS "maxAgents", r.paused`
const FLOW = `w.id, w.repository_id AS "repositoryId", w.base_sha AS "baseSha", w.status`
const TASK_META = `t.id, t.run_id AS "runId", t.name, t.harness, t.model, t.effort, t.status, t.attempt, t.error`
const TASK = `${TASK_META}, t.prompt, t.output`
export type ClaimedTask = Task & { repositoryId: string }
export type TaskMetadata = Omit<Task, 'output' | 'prompt'>
const Metadata = Task.omit({ output: true, prompt: true })
const Event = z.object({
  sequence: z.coerce.number(),
  taskId: z.string().nullable(),
  type: z.string(),
  at: z.coerce.number(),
  payload: z.record(z.string(), z.unknown()),
})

type Executor = Pick<PoolClient, 'query'>
export interface PostgresStoreOptions {
  databaseUrl: string
  directUrl: string
  hostId: string
  userId?: string
  onError?: (error: unknown) => void
}

/** Neon owns all durable state. A direct session lock prevents two processes recovering the same host. */
export class PostgresStore {
  private pool: Pool
  private lock: Client
  private hostId: string
  private closed = false
  private constructor(options: PostgresStoreOptions) {
    this.hostId = z.uuid().parse(options.hostId)
    if (new URL(options.directUrl).hostname.includes('-pooler'))
      throw new Error('NEON_DATABASE_URL_UNPOOLED must be a direct connection for host ownership')
    this.pool = new Pool({
      connectionString: options.databaseUrl,
      max: 8,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
    })
    this.lock = new Client({ connectionString: options.directUrl, connectionTimeoutMillis: 15_000 })
    this.pool.on('error', (error) => options.onError?.(error))
    this.lock.on('error', (error) => options.onError?.(error))
  }

  static async open(options: PostgresStoreOptions): Promise<PostgresStore> {
    const store = new PostgresStore(options)
    try {
      await store.lock.connect()
      const ownership = await store.lock.query(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
        [`adamant-host:${store.hostId}`],
      )
      if (!ownership.rows[0]?.locked) throw new Error('Another process already owns this host')
      const host = await store.pool.query(
        `INSERT INTO orchestrator.hosts (id,user_id) VALUES ($1,$2)
        ON CONFLICT(id) DO UPDATE SET id = excluded.id WHERE orchestrator.hosts.user_id IS NOT DISTINCT FROM excluded.user_id RETURNING id`,
        [store.hostId, options.userId ?? null],
      )
      if (host.rowCount !== 1) throw new Error('Host belongs to another user')
      await store.transaction(async (tx) => {
        await tx.query(
          `UPDATE orchestrator.tasks t SET status = CASE WHEN t.attempt < $2 THEN 'queued' ELSE 'failed' END,
          error = CASE WHEN t.attempt < $2 THEN t.error ELSE 'Host interrupted at retry limit' END
          FROM orchestrator.workflows w, orchestrator.repositories r
          WHERE t.run_id = w.id AND w.repository_id = r.id AND r.host_id = $1 AND t.status = 'running'`,
          [store.hostId, MAX_ATTEMPTS],
        )
        const failed = await tx.query(
          `SELECT DISTINCT w.id FROM orchestrator.workflows w JOIN orchestrator.repositories r ON r.id = w.repository_id
          JOIN orchestrator.tasks t ON t.run_id = w.id WHERE r.host_id = $1 AND w.status = 'running' AND t.status = 'failed'`,
          [store.hostId],
        )
        for (const row of failed.rows)
          await store.failWorkflow(tx, z.object({ id: z.uuid() }).parse(row).id)
      })
      return store
    } catch (error) {
      await store.close()
      throw error
    }
  }

  private async transaction<T>(callback: (tx: PoolClient) => Promise<T>): Promise<T> {
    const tx = await this.pool.connect()
    try {
      await tx.query('BEGIN')
      // Serializes short state transitions for this host, not its model calls or Git commands.
      await tx.query('SELECT id FROM orchestrator.hosts WHERE id = $1 FOR UPDATE', [this.hostId])
      const result = await callback(tx)
      await tx.query('COMMIT')
      return result
    } catch (error) {
      await tx.query('ROLLBACK')
      throw error
    } finally {
      tx.release()
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await Promise.allSettled([this.lock.end(), this.pool.end()])
  }

  async registerRepository(repositoryPath: string, maxAgents = 2): Promise<Repository> {
    Repository.parse({ id: randomUUID(), path: repositoryPath, maxAgents })
    const result = await this.pool.query(
      `INSERT INTO orchestrator.repositories(id,host_id,path,max_agents) VALUES($1,$2,$3,$4)
      ON CONFLICT(host_id,path) DO UPDATE SET path = excluded.path RETURNING id,path,max_agents AS "maxAgents",paused`,
      [randomUUID(), this.hostId, repositoryPath, maxAgents],
    )
    return Repository.parse(result.rows[0])
  }
  async repositories(): Promise<Repository[]> {
    return (
      await this.pool.query(
        `SELECT ${REPO} FROM orchestrator.repositories r WHERE r.host_id = $1 ORDER BY r.path`,
        [this.hostId],
      )
    ).rows.map((row) => Repository.parse(row))
  }
  async repository(id: string): Promise<Repository> {
    const result = await this.pool.query(
      `SELECT ${REPO} FROM orchestrator.repositories r WHERE r.id = $1 AND r.host_id = $2`,
      [id, this.hostId],
    )
    if (!result.rows[0]) throw new Error('Repository not found')
    return Repository.parse(result.rows[0])
  }
  async configureRepository(id: string, input: RepositorySettings): Promise<Repository> {
    const settings = RepositorySettings.parse(input)
    const result = await this.pool.query(
      `UPDATE orchestrator.repositories r SET max_agents = coalesce($3,max_agents), paused = coalesce($4,paused)
      WHERE r.id = $1 AND r.host_id = $2 RETURNING ${REPO}`,
      [id, this.hostId, settings.maxAgents ?? null, settings.paused ?? null],
    )
    if (!result.rows[0]) throw new Error('Repository not found')
    return Repository.parse(result.rows[0])
  }
  async status() {
    const result = await this.pool.query(
      `SELECT
      (SELECT count(*)::int FROM orchestrator.repositories WHERE host_id=$1) AS repositories,
      count(DISTINCT w.id) FILTER (WHERE w.status='running')::int AS workflows,
      count(t.id) FILTER (WHERE t.status='running')::int AS "activeTasks",
      count(t.id) FILTER (WHERE t.status IN ('waiting','queued'))::int AS "pendingTasks"
      FROM orchestrator.repositories r LEFT JOIN orchestrator.workflows w ON w.repository_id=r.id
      LEFT JOIN orchestrator.tasks t ON t.run_id=w.id WHERE r.host_id=$1`,
      [this.hostId],
    )
    return {
      storage: 'postgres' as const,
      ...z
        .object({
          repositories: z.number(),
          workflows: z.number(),
          activeTasks: z.number(),
          pendingTasks: z.number(),
        })
        .parse(result.rows[0]),
    }
  }
  async start(input: WorkflowInput, baseSha: string): Promise<Workflow> {
    input = WorkflowInput.parse(input)
    const specification = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    return this.transaction(async (tx) => {
      const repo = await tx.query(
        'SELECT id FROM orchestrator.repositories WHERE id=$1 AND host_id=$2',
        [input.repositoryId, this.hostId],
      )
      if (!repo.rows[0]) throw new Error('Repository not found')
      const previous = await tx.query(
        `SELECT ${FLOW}, w.specification FROM orchestrator.workflows w WHERE w.repository_id=$1 AND w.request_key=$2`,
        [input.repositoryId, input.idempotencyKey],
      )
      if (previous.rows[0]) {
        if (previous.rows[0].specification !== specification)
          throw new Error('Idempotency key already used for a different workflow')
        return Workflow.parse(previous.rows[0])
      }
      const id = randomUUID()
      await tx.query(
        `INSERT INTO orchestrator.workflows(id,repository_id,base_sha,status,request_key,specification) VALUES($1,$2,$3,'running',$4,$5)`,
        [id, input.repositoryId, baseSha, input.idempotencyKey, specification],
      )
      const ids = new Map(input.tasks.map((task) => [task.name, randomUUID()]))
      for (const task of input.tasks)
        await tx.query(
          `INSERT INTO orchestrator.tasks(id,run_id,name,prompt,harness,status,model,effort) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            ids.get(task.name),
            id,
            task.name,
            redactText(task.prompt),
            task.harness,
            task.dependsOn.length ? 'waiting' : 'queued',
            task.model ?? null,
            task.effort ?? null,
          ],
        )
      for (const task of input.tasks)
        for (const dependency of new Set(task.dependsOn))
          await tx.query(
            'INSERT INTO orchestrator.dependencies(task_id,dependency_id) VALUES($1,$2)',
            [ids.get(task.name), ids.get(dependency)],
          )
      await this.record(tx, id, null, 'workflow.started', { tasks: input.tasks.length })
      return { id, repositoryId: input.repositoryId, baseSha, status: 'running' }
    })
  }
  async workflow(id: string): Promise<Workflow> {
    const result = await this.pool.query(
      `SELECT ${FLOW} FROM orchestrator.workflows w JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2`,
      [id, this.hostId],
    )
    if (!result.rows[0]) throw new Error('Workflow not found')
    return Workflow.parse(result.rows[0])
  }
  async workflows(repositoryId: string): Promise<Workflow[]> {
    return (
      await this.pool.query(
        `SELECT ${FLOW} FROM orchestrator.workflows w JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE r.id=$1 AND r.host_id=$2 ORDER BY w.created_at DESC,w.id LIMIT 100`,
        [repositoryId, this.hostId],
      )
    ).rows.map((row) => Workflow.parse(row))
  }
  /** The newest workflow whose idempotency key starts with `keyPrefix`; one indexed query. */
  async latestWorkflow(repositoryId: string, keyPrefix: string): Promise<Workflow | null> {
    const result = await this.pool.query(
      `SELECT ${FLOW} FROM orchestrator.workflows w JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE r.id=$1 AND r.host_id=$2 AND starts_with(w.request_key,$3) ORDER BY w.created_at DESC,w.id LIMIT 1`,
      [repositoryId, this.hostId, keyPrefix],
    )
    return result.rows[0] ? Workflow.parse(result.rows[0]) : null
  }
  /**
   * A workflow's state without its events, in two queries sent together: the workflow with its
   * first and last event times (read by sequence, so the index answers them), and the tasks'
   * metadata with only the named tasks' outputs.
   */
  async summary(runId: string, outputsOf: readonly string[]): Promise<WorkflowSummary> {
    const [flow, tasks] = await Promise.all([
      this.pool.query(
        `SELECT ${FLOW},
          (SELECT e.at FROM orchestrator.events e WHERE e.run_id=w.id ORDER BY e.sequence LIMIT 1) AS "startedAt",
          (SELECT e.at FROM orchestrator.events e WHERE e.run_id=w.id ORDER BY e.sequence DESC LIMIT 1) AS "finishedAt"
        FROM orchestrator.workflows w JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2`,
        [runId, this.hostId],
      ),
      this.pool.query(
        `SELECT ${TASK_META}, CASE WHEN t.name = ANY($3::text[]) THEN t.output END AS output FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2 ORDER BY t.created_at,t.name`,
        [runId, this.hostId, [...outputsOf]],
      ),
    ])
    const row = flow.rows[0]
    if (!row) throw new Error('Workflow not found')
    const at = z.coerce.number().nullable()
    return WorkflowSummary.parse({
      workflow: Workflow.parse(row),
      tasks: tasks.rows,
      startedAt: at.parse(row.startedAt),
      finishedAt: at.parse(row.finishedAt),
    })
  }
  async tasks(runId: string): Promise<Task[]> {
    return (
      await this.pool.query(
        `SELECT ${TASK} FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2 ORDER BY t.created_at,t.name`,
        [runId, this.hostId],
      )
    ).rows.map((row) => Task.parse(row))
  }
  async taskMetadata(runId: string): Promise<TaskMetadata[]> {
    return (
      await this.pool.query(
        `SELECT ${TASK_META} FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2 ORDER BY t.created_at,t.name`,
        [runId, this.hostId],
      )
    ).rows.map((row) => Metadata.parse(row))
  }
  async taskOutput(runId: string, taskId: string, offset: number, length: number) {
    const result = await this.pool.query(
      `SELECT t.output FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND t.id=$2 AND r.host_id=$3`,
      [runId, taskId, this.hostId],
    )
    if (!result.rows[0]) throw new Error('Task not found')
    const body = JSON.stringify(result.rows[0].output)
    return {
      taskId,
      runId,
      totalCharacters: body.length,
      offset,
      content: body.slice(offset, offset + length),
      nextOffset: offset + length < body.length ? offset + length : null,
    }
  }
  async claim(
    maxAgents: number,
    now = Date.now(),
    blockedRepositories: string[] = [],
  ): Promise<ClaimedTask | null> {
    return this.transaction(async (tx) => {
      await tx.query(
        `UPDATE orchestrator.tasks t SET status='queued' FROM orchestrator.workflows w,orchestrator.repositories r
        WHERE t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1 AND t.status='waiting' AND w.status='running'
        AND NOT EXISTS(SELECT 1 FROM orchestrator.dependencies d JOIN orchestrator.tasks p ON p.id=d.dependency_id WHERE d.task_id=t.id AND p.status!='succeeded')`,
        [this.hostId],
      )
      const result = await tx.query(
        `SELECT ${TASK},w.repository_id AS "repositoryId" FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id
        WHERE r.host_id=$1 AND NOT r.paused AND w.status='running' AND t.status='queued' AND t.available_at<=$2 AND NOT(r.id=ANY($3::uuid[]))
        AND (SELECT count(*) FROM orchestrator.tasks a JOIN orchestrator.workflows b ON b.id=a.run_id JOIN orchestrator.repositories c ON c.id=b.repository_id WHERE a.status='running' AND c.host_id=$1)<$4
        AND (SELECT count(*) FROM orchestrator.tasks a JOIN orchestrator.workflows b ON b.id=a.run_id WHERE a.status='running' AND b.repository_id=r.id)<r.max_agents
        ORDER BY t.created_at,t.name LIMIT 1 FOR UPDATE OF t SKIP LOCKED`,
        [this.hostId, now, blockedRepositories, maxAgents],
      )
      const row = result.rows[0]
      if (!row) return null
      const task = Task.parse(row)
      await tx.query(
        `UPDATE orchestrator.tasks SET status='running',attempt=attempt+1 WHERE id=$1`,
        [task.id],
      )
      await this.record(tx, task.runId, task.id, 'agent.started', { attempt: task.attempt + 1 })
      return {
        ...task,
        status: 'running',
        attempt: task.attempt + 1,
        repositoryId: z.uuid().parse(row.repositoryId),
      }
    })
  }
  async dependencies(taskId: string): Promise<{ name: string; output: TaskOutput }[]> {
    const result = await this.pool.query(
      `SELECT p.name,p.output FROM orchestrator.dependencies d JOIN orchestrator.tasks p ON p.id=d.dependency_id JOIN orchestrator.tasks t ON t.id=d.task_id JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE d.task_id=$1 AND r.host_id=$2 ORDER BY p.created_at,p.name`,
      [taskId, this.hostId],
    )
    return result.rows.map((row) => z.object({ name: z.string(), output: TaskOutput }).parse(row))
  }
  async finish(task: Task, output: TaskOutput): Promise<boolean> {
    return this.transaction(async (tx) => {
      const result = await tx.query(
        `UPDATE orchestrator.tasks t SET status='succeeded',output=$1,error=NULL FROM orchestrator.workflows w,orchestrator.repositories r WHERE t.id=$2 AND t.attempt=$3 AND t.status='running' AND t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$4 RETURNING t.id`,
        [JSON.stringify(redact(TaskOutput.parse(output))), task.id, task.attempt, this.hostId],
      )
      if (!result.rowCount) return false
      await this.record(tx, task.runId, task.id, 'agent.completed', {})
      const finished = await tx.query(
        `UPDATE orchestrator.workflows w SET status='succeeded' WHERE w.id=$1 AND w.status='running' AND NOT EXISTS(SELECT 1 FROM orchestrator.tasks t WHERE t.run_id=w.id AND t.status!='succeeded') RETURNING w.id`,
        [task.runId],
      )
      if (finished.rowCount) await this.record(tx, task.runId, null, 'workflow.completed', {})
      return true
    })
  }
  /** `retryAt` replaces the backoff: a task limited by its provider retries when that resets. */
  async fail(
    task: Task,
    error: unknown,
    now = Date.now(),
    retryAt?: number,
    /** False for a failure another attempt would only repeat, such as a stalled or timed-out run. */
    retryable = true,
  ): Promise<void> {
    await this.transaction(async (tx) => {
      const retry = retryable && task.attempt < MAX_ATTEMPTS
      const result = await tx.query(
        `UPDATE orchestrator.tasks t SET status=$1,error=$2,available_at=$3 FROM orchestrator.workflows w,orchestrator.repositories r WHERE t.id=$4 AND t.status='running' AND t.attempt=$5 AND t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$6 RETURNING t.id`,
        [
          retry ? 'queued' : 'failed',
          // Shown on the task; the endpoints an SDK names in its errors are not.
          redactText(publicMessage(error, 'The agent task failed.')).slice(0, 2000),
          retryAt ?? now + 1000 * 2 ** task.attempt,
          task.id,
          task.attempt,
          this.hostId,
        ],
      )
      if (!result.rowCount) return
      await this.record(tx, task.runId, task.id, retry ? 'agent.retrying' : 'agent.failed', {
        attempt: task.attempt,
      })
      if (!retry) await this.failWorkflow(tx, task.runId)
    })
  }
  private async failWorkflow(tx: Executor, runId: string) {
    await tx.query(
      `UPDATE orchestrator.workflows SET status='failed' WHERE id=$1 AND status='running'`,
      [runId],
    )
    await tx.query(
      `UPDATE orchestrator.tasks SET status='cancelled' WHERE run_id=$1 AND status IN('queued','waiting','running')`,
      [runId],
    )
    await this.record(tx, runId, null, 'workflow.failed', {})
  }
  async cancel(runId: string): Promise<void> {
    await this.transaction(async (tx) => {
      const result = await tx.query(
        `UPDATE orchestrator.workflows w SET status='cancelled' FROM orchestrator.repositories r WHERE w.id=$1 AND w.repository_id=r.id AND r.host_id=$2 AND w.status='running' RETURNING w.id`,
        [runId, this.hostId],
      )
      if (!result.rowCount) return
      await tx.query(
        `UPDATE orchestrator.tasks SET status='cancelled' WHERE run_id=$1 AND status IN('queued','waiting','running')`,
        [runId],
      )
      await this.record(tx, runId, null, 'workflow.cancelled', {})
    })
  }
  async interrupt(task: Task): Promise<void> {
    if (task.attempt >= MAX_ATTEMPTS)
      return this.fail(task, new Error('Host interrupted at retry limit'))
    await this.pool.query(
      `UPDATE orchestrator.tasks t SET status='queued' FROM orchestrator.workflows w,orchestrator.repositories r WHERE t.id=$1 AND t.status='running' AND t.attempt=$2 AND t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$3`,
      [task.id, task.attempt, this.hostId],
    )
  }
  async nextWake(now = Date.now()): Promise<number | null> {
    const result = await this.pool.query(
      `SELECT min(t.available_at) AS at FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE r.host_id=$1 AND NOT r.paused AND w.status='running' AND t.status='queued' AND t.available_at>$2`,
      [this.hostId, now],
    )
    const value = result.rows[0]?.at
    return value == null ? null : z.coerce.number().parse(value)
  }
  async sendMessage(sender: Task, recipientId: string, body: string): Promise<void> {
    if (!body.trim() || body.length > 8000)
      throw new Error('Message must contain 1 to 8000 characters')
    await this.transaction(async (tx) => {
      const peers = await tx.query(
        `SELECT t.id FROM orchestrator.tasks t JOIN orchestrator.workflows w ON w.id=t.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE w.id=$1 AND r.host_id=$2 AND t.id IN($3,$4) AND t.status IN('queued','waiting','running')`,
        [sender.runId, this.hostId, sender.id, recipientId],
      )
      const live = await tx.query(
        `SELECT id FROM orchestrator.tasks WHERE id=$1 AND status='running' AND attempt=$2`,
        [sender.id, sender.attempt],
      )
      if (peers.rowCount !== 2 || !live.rowCount)
        throw new Error('Message must target an active peer in this workflow')
      const count = await tx.query(
        'SELECT count(*)::int AS count FROM orchestrator.messages WHERE sender=$1',
        [sender.id],
      )
      if ((count.rows[0]?.count ?? 0) >= 32) throw new Error('Message budget exhausted')
      await tx.query(
        'INSERT INTO orchestrator.messages(run_id,sender,recipient,body) VALUES($1,$2,$3,$4)',
        [sender.runId, sender.id, recipientId, redactText(body)],
      )
    })
  }
  async messages(taskId: string): Promise<{ from: string; body: string }[]> {
    const result = await this.pool.query(
      `SELECT s.name AS "from",m.body FROM orchestrator.messages m JOIN orchestrator.tasks s ON s.id=m.sender JOIN orchestrator.workflows w ON w.id=m.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE m.recipient=$1 AND r.host_id=$2 ORDER BY m.sequence DESC LIMIT 32`,
      [taskId, this.hostId],
    )
    return result.rows
      .map((row) => z.object({ from: z.string(), body: z.string() }).parse(row))
      .reverse()
  }
  private async record(
    tx: Executor,
    runId: string,
    taskId: string | null,
    type: string,
    payload: Record<string, unknown>,
  ) {
    const serialized = JSON.stringify(redact(payload))
    if (Buffer.byteLength(serialized) > 16_000) throw new Error('Audit event exceeds payload limit')
    await tx.query(
      'INSERT INTO orchestrator.events(run_id,task_id,type,at,payload) VALUES($1,$2,$3,$4,$5)',
      [runId, taskId, type, Date.now(), serialized],
    )
  }
  async audit(
    runId: string,
    taskId: string | null,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.workflow(runId)
    await this.record(this.pool, runId, taskId, type, payload)
  }
  async events(runId: string, after = 0) {
    const result = await this.pool.query(
      `SELECT e.sequence,e.task_id AS "taskId",e.type,e.at,e.payload FROM orchestrator.events e JOIN orchestrator.workflows w ON w.id=e.run_id JOIN orchestrator.repositories r ON r.id=w.repository_id WHERE e.run_id=$1 AND r.host_id=$2 AND e.sequence>$3 ORDER BY e.sequence LIMIT 500`,
      [runId, this.hostId, after],
    )
    const page: z.infer<typeof Event>[] = []
    let bytes = 0
    for (const row of result.rows) {
      const event = Event.parse(row)
      const size = Buffer.byteLength(JSON.stringify(event))
      if (page.length && bytes + size > 512 * 1024) break
      page.push(event)
      bytes += size
    }
    return page
  }
}

export type OrchestratorStore = Pick<
  PostgresStore,
  | 'close'
  | 'registerRepository'
  | 'repositories'
  | 'repository'
  | 'configureRepository'
  | 'status'
  | 'start'
  | 'workflow'
  | 'workflows'
  | 'tasks'
  | 'taskMetadata'
  | 'taskOutput'
  | 'claim'
  | 'dependencies'
  | 'finish'
  | 'fail'
  | 'cancel'
  | 'interrupt'
  | 'nextWake'
  | 'sendMessage'
  | 'messages'
  | 'audit'
  | 'events'
>
