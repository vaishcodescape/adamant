// Performance scans of a registered folder, run by the local repository host as a read-only
// workflow (two scanners, then a ranker). The renderer names a folder; main checks it is one the
// user added, finds or registers it with the host, and hands back the latest scan with its
// findings already validated and ranked.
import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { parsePerfReport } from '../../../../packages/contract/src/performance.ts'
import {
  HostRequest,
  Repository,
  Task,
  TaskOutput,
  Workflow,
  performanceWorkflow,
} from '../../../../server/orchestrator/contract.ts'
import { type LocalHostClient } from './local-host-client'
import { readGitOutput, registeredWorkspacePaths } from './workspaces'

type Host = Pick<LocalHostClient, 'request'>

const RANKER = 'perf-ranker'
// Enough to step past other workflows a busy folder ran since its last scan.
const SEARCH_DEPTH = 25

// A snapshot without outputs carries task metadata only, so only what a scan reads is required.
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
  events: z.array(z.object({ at: z.number() }).loose()),
})

/** The run each folder's latest scan is, once found, so it is not searched for again. */
const latestRun = new Map<string, string>()

function call(host: Host, request: unknown): Promise<unknown> {
  return host.request(HostRequest.parse(request))
}

async function registeredFolder(value: unknown): Promise<string> {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw new Error('Choose a folder to scan')
  }
  if (!registeredWorkspacePaths().includes(value)) {
    throw new Error('That folder is not in your list.')
  }
  return value
}

async function headOf(folder: string): Promise<string | null> {
  const out = await readGitOutput(folder, ['rev-parse', 'HEAD'], 200)
  if (!out.ok || out.exitCode !== 0) return null
  const sha = out.stdout.trim()
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

async function hostRepository(host: Host, folder: string, register: boolean) {
  const repositories = z.array(Repository).parse(await call(host, { method: 'repositories' }))
  const root = await realpath(folder).catch(() => folder)
  const known = repositories.find((repository) => [folder, root].includes(repository.path))
  if (known || !register) return known ?? null
  return Repository.parse(await call(host, { method: 'register', directory: folder }))
}

async function snapshot(host: Host, runId: string, includeOutputs: boolean) {
  return Snapshot.parse(await call(host, { method: 'snapshot', runId, includeOutputs }))
}

async function findLatestScan(host: Host, repositoryId: string): Promise<string | null> {
  const workflows = z.array(Workflow).parse(await call(host, { method: 'workflows', repositoryId }))
  for (const workflow of workflows.slice(0, SEARCH_DEPTH)) {
    const found = await snapshot(host, workflow.id, false)
    if (found.tasks.some((task) => task.name === RANKER)) return workflow.id
  }
  return null
}

function noScan(headSha: string | null, error: string | null = null): PerformanceScan {
  return {
    state: 'none',
    runId: null,
    baseSha: null,
    headSha,
    startedAt: null,
    finishedAt: null,
    agents: [],
    findings: [],
    error,
  }
}

async function scanOf(host: Host, runId: string, headSha: string | null): Promise<PerformanceScan> {
  const found = await snapshot(host, runId, true)
  const ranker = found.tasks.find((task) => task.name === RANKER)
  const findings = ranker?.output ? parsePerfReport(ranker.output.summary) : null
  const failed = found.tasks.find((task) => task.status === 'failed')
  const state = found.workflow.status
  let error: string | null = null
  if (state === 'failed') error = failed?.error ?? 'The scan failed.'
  else if (state === 'succeeded' && findings === null) {
    error = 'The scan finished without a report Adamant could read.'
  }
  return {
    state,
    runId,
    baseSha: found.workflow.baseSha,
    headSha,
    startedAt: found.events[0]?.at ?? null,
    finishedAt: state === 'running' ? null : (found.events.at(-1)?.at ?? null),
    agents: found.tasks.map((task) => ({ name: task.name, status: task.status })),
    findings: findings ?? [],
    error,
  }
}

export async function getPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  const folder = await registeredFolder(folderPath)
  const headSha = await headOf(folder)
  const repository = await hostRepository(host, folder, false)
  if (repository === null) return noScan(headSha)
  const runId = latestRun.get(folder) ?? (await findLatestScan(host, repository.id))
  if (runId === null) return noScan(headSha)
  latestRun.set(folder, runId)
  return scanOf(host, runId, headSha)
}

export async function startPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  const current = await getPerformanceScan(host, folderPath)
  if (current.state === 'running') return current
  const folder = await registeredFolder(folderPath)
  const repository = await hostRepository(host, folder, true)
  if (repository === null) throw new Error('The repository host could not take this folder.')
  const started = Workflow.parse(
    await call(host, {
      method: 'start',
      input: performanceWorkflow(
        repository.id,
        `perf:${(current.headSha ?? 'head').slice(0, 12)}:${String(Date.now())}`,
      ),
    }),
  )
  latestRun.set(folder, started.id)
  return scanOf(host, started.id, current.headSha)
}

export async function cancelPerformanceScan(
  host: Host,
  folderPath: unknown,
): Promise<PerformanceScan> {
  const current = await getPerformanceScan(host, folderPath)
  if (current.state !== 'running' || current.runId === null) return current
  await call(host, { method: 'cancel', runId: current.runId })
  return getPerformanceScan(host, folderPath)
}
