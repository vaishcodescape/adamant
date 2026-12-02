// Reads a folder's performance scan from the local repository host in as few round trips as it
// can, since each one reaches Postgres (Neon, over the network) through the host. Kept free of
// Electron so it can be tested with a fake host; performance-scans.ts supplies the folder checks.
import { z } from 'zod'
import { type PerformanceScan } from '@adamant/desktop-contract'
import { parsePerfReport } from '../../../../packages/contract/src/performance.ts'
import {
  HostRequest,
  PERFORMANCE_KEY_PREFIX,
  Repository,
  Workflow,
  WorkflowSummary,
  performanceWorkflow,
} from '../../../../server/orchestrator/contract.ts'
/** What the reader needs of `LocalHostClient`, by shape: that module cannot load outside Electron. */
export interface ScanHost {
  request(request: unknown): Promise<unknown>
}

const RANKER = 'perf-ranker'

/** A registered folder, as the scan reads it: its path, real path and current commit. */
export interface ScanFolder {
  readonly folder: string
  readonly root: string
  readonly headSha: string | null
}

/**
 * What is remembered between reads for the life of the host. Each fact can only go stale by the
 * host forgetting a repository or a scan, which both reads recover from.
 */
export interface ScanCache {
  /** The host's repository id for each folder, so the full repository list is read once. */
  readonly repositoryIds: Map<string, string>
  /** Each folder's latest scan, once found or started. */
  readonly latestRun: Map<string, string>
}

export function createScanCache(): ScanCache {
  return { repositoryIds: new Map(), latestRun: new Map() }
}

function windowsPath(value: string): boolean {
  const path = value.trim()
  return path.includes('\\') || path.startsWith('\\\\?\\') || /^[A-Za-z]:[\\/]/.test(path)
}

/**
 * One folder written two ways. Windows reports the same directory with different slashes,
 * drive-letter case, a trailing separator, or a `\\?\` prefix. A drive-letter path is compared
 * that way even when this process is not Windows, so the rule can be tested anywhere.
 */
export function sameScanPath(a: string, b: string, platform = process.platform): boolean {
  const windows = platform === 'win32' || windowsPath(a) || windowsPath(b)
  const normalize = (value: string): string => {
    let path = value.trim()
    if (!windows) return path.replace(/\/+$/, '') || path
    path = path.replace(/\//g, '\\')
    if (path.toLowerCase().startsWith('\\\\?\\unc\\')) path = `\\\\${path.slice(8)}`
    else if (path.toLowerCase().startsWith('\\\\?\\')) path = path.slice(4)
    path = path.replace(/\\+$/, '')
    const drive = /^[A-Za-z]:/.exec(path)?.[0] ?? ''
    const rest = drive.length > 0 ? path.slice(drive.length) : path
    const parts: string[] = []
    for (const part of rest.split('\\')) {
      if (part.length === 0 || part === '.') continue
      if (part === '..') {
        parts.pop()
        continue
      }
      parts.push(part)
    }
    return `${drive}\\${parts.join('\\')}`.toLowerCase()
  }
  return normalize(a) === normalize(b)
}

function call(host: ScanHost, request: unknown): Promise<unknown> {
  return host.request(HostRequest.parse(request))
}

async function repositoryIdOf(
  host: ScanHost,
  cache: ScanCache,
  target: ScanFolder,
  register: boolean,
): Promise<string | null> {
  const cached = cache.repositoryIds.get(target.folder)
  if (cached) return cached
  const repositories = z.array(Repository).parse(await call(host, { method: 'repositories' }))
  let known = repositories.find(
    (repository) =>
      sameScanPath(repository.path, target.folder) || sameScanPath(repository.path, target.root),
  )
  if (!known && register) {
    known = Repository.parse(await call(host, { method: 'register', directory: target.folder }))
  }
  if (!known) return null
  cache.repositoryIds.set(target.folder, known.id)
  return known.id
}

/** The host's answer for a repository or workflow it does not have. */
function isNotFound(error: unknown): boolean {
  return error instanceof Error && /(Repository|Workflow) not found/.test(error.message)
}

function forget(cache: ScanCache, folder: string): void {
  cache.repositoryIds.delete(folder)
  cache.latestRun.delete(folder)
}

function noScan(headSha: string | null): PerformanceScan {
  return {
    state: 'none',
    runId: null,
    baseSha: null,
    headSha,
    startedAt: null,
    finishedAt: null,
    agents: [],
    findings: [],
    error: null,
  }
}

/** One host request: task states, the ranker's report only, and the first and last event times. */
async function scanOf(
  host: ScanHost,
  runId: string,
  headSha: string | null,
): Promise<PerformanceScan> {
  const found = WorkflowSummary.parse(
    await call(host, { method: 'summary', runId, outputsOf: [RANKER] }),
  )
  const ranker = found.tasks.find((task) => task.name === RANKER)
  const findings = ranker?.output ? parsePerfReport(ranker.output.summary) : null
  const failed = found.tasks.find((task) => task.status === 'failed')
  // `succeeded` with no findings is what the panel shows as a clean scan. An unreadable report
  // is not that: keep the workflow's own failure, and surface a missing report as one too.
  let state = found.workflow.status
  let error: string | null = null
  if (state === 'failed') error = failed?.error ?? 'The scan failed.'
  else if (state === 'succeeded' && findings === null) {
    state = 'failed'
    error = 'The scan finished without a report Adamant could read.'
  }
  return {
    state,
    runId,
    baseSha: found.workflow.baseSha,
    headSha,
    startedAt: found.startedAt,
    finishedAt: state === 'running' ? null : found.finishedAt,
    agents: found.tasks.map((task) => ({ name: task.name, status: task.status })),
    findings: findings ?? [],
    error,
  }
}

/**
 * The folder's latest scan. Cold, three host requests (repositories, latestWorkflow, summary);
 * after that, one. It used to read up to 25 workflows one after another to find the scan, each
 * with all of its events, and did so on every visit to a folder that had never been scanned.
 */
export async function readScan(
  host: ScanHost,
  cache: ScanCache,
  target: ScanFolder,
): Promise<PerformanceScan> {
  const repositoryId = await repositoryIdOf(host, cache, target, false)
  if (repositoryId === null) return noScan(target.headSha)
  let runId = cache.latestRun.get(target.folder)
  if (runId !== undefined) {
    try {
      return await scanOf(host, runId, target.headSha)
    } catch (error) {
      // A remembered scan the host no longer knows (its database was reset, say): forget what
      // this folder remembers and look it up once more from scratch.
      if (!isNotFound(error)) throw error
      forget(cache, target.folder)
      return readScan(host, cache, target)
    }
  }
  let latest: Workflow | null
  try {
    latest = z.nullable(Workflow).parse(
      await call(host, {
        method: 'latestWorkflow',
        repositoryId,
        keyPrefix: PERFORMANCE_KEY_PREFIX,
      }),
    )
  } catch (error) {
    // The remembered repository id is one the host no longer has (it restarted on a fresh
    // database): look the folder up again instead of failing every read until the app restarts.
    if (!isNotFound(error)) throw error
    forget(cache, target.folder)
    return readScan(host, cache, target)
  }
  if (latest === null) return noScan(target.headSha)
  runId = latest.id
  cache.latestRun.set(target.folder, runId)
  return scanOf(host, runId, target.headSha)
}

export async function startScan(
  host: ScanHost,
  cache: ScanCache,
  target: ScanFolder,
): Promise<PerformanceScan> {
  const current = await readScan(host, cache, target)
  if (current.state === 'running') return current
  const start = async () => {
    const repositoryId = await repositoryIdOf(host, cache, target, true)
    if (repositoryId === null) throw new Error('The repository host could not take this folder.')
    return Workflow.parse(
      await call(host, {
        method: 'start',
        input: performanceWorkflow(
          repositoryId,
          `${PERFORMANCE_KEY_PREFIX}${(target.headSha ?? 'head').slice(0, 12)}:${String(Date.now())}`,
        ),
      }),
    )
  }
  let started: Workflow
  try {
    started = await start()
  } catch (error) {
    // A remembered id the host no longer knows (its database was reset, say): look it up again.
    // Only on that error, so a lost response to a start that did commit never starts a second scan.
    // Any other failure drops the remembered run: the start may have committed, and the next read
    // has to ask which scan is newest instead of showing the old one for the rest of the session.
    if (isNotFound(error) && cache.repositoryIds.has(target.folder)) {
      forget(cache, target.folder)
      started = await start()
    } else {
      cache.latestRun.delete(target.folder)
      throw error
    }
  }
  cache.latestRun.set(target.folder, started.id)
  return scanOf(host, started.id, target.headSha)
}

export async function cancelScan(
  host: ScanHost,
  cache: ScanCache,
  target: ScanFolder,
): Promise<PerformanceScan> {
  const current = await readScan(host, cache, target)
  if (current.state !== 'running' || current.runId === null) return current
  await call(host, { method: 'cancel', runId: current.runId })
  return scanOf(host, current.runId, target.headSha)
}
