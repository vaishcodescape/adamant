// No React and no DOM, so node:test loads it as it is. The contract import is types only.
import { type LocalWorkflowSnapshot } from '@adamant/desktop-contract'

/** One tool call an agent made, as the orchestrator recorded it. */
export interface AgentStep {
  readonly tool: string
  /** The path or command it worked on, already redacted and cut to one line; null when the
   *  harness does not report one. */
  readonly detail: string | null
  readonly ok: boolean
  readonly at: number
}

export interface AgentActivity {
  readonly steps: number
  readonly last: AgentStep | null
  /** When each recent step happened, oldest first, for the heartbeat. */
  readonly ticks: ReadonlyArray<number>
}

export interface ScanActivity {
  /** The last event sequence read, passed back as `after` on the next poll. */
  readonly cursor: number
  /** Task id to agent name, learned from the snapshots. */
  readonly names: Readonly<Record<string, string>>
  readonly agents: Readonly<Record<string, AgentActivity>>
}

export const EMPTY_SCAN_ACTIVITY: ScanActivity = { cursor: 0, names: {}, agents: {} }

/** Enough ticks for the heartbeat's window; older ones are dropped. */
const MAX_TICKS = 60

/**
 * Folds one `getLocalWorkflow(runId, after)` snapshot into what the panel shows. Only
 * `agent.tool` events count as steps; events at or before the cursor are skipped, so a snapshot
 * that repeats some is harmless.
 */
export function foldScanActivity(
  previous: ScanActivity,
  snapshot: Pick<LocalWorkflowSnapshot, 'tasks' | 'events'>,
): ScanActivity {
  const names: Record<string, string> = { ...previous.names }
  for (const task of snapshot.tasks) names[task.id] = task.name
  const agents: Record<string, AgentActivity> = { ...previous.agents }
  let cursor = previous.cursor
  for (const event of snapshot.events) {
    if (event.sequence <= cursor) continue
    cursor = event.sequence
    if (event.type !== 'agent.tool' || event.taskId === null) continue
    const name = names[event.taskId]
    if (name === undefined) continue
    const tool = event.payload['name']
    const detail = event.payload['detail']
    const step: AgentStep = {
      tool: typeof tool === 'string' ? tool : 'tool',
      detail: typeof detail === 'string' && detail.trim() !== '' ? detail : null,
      ok: event.payload['outcome'] !== 'error',
      at: event.at,
    }
    const before = agents[name]
    agents[name] = {
      steps: (before?.steps ?? 0) + 1,
      last: step,
      ticks: [...(before?.ticks ?? []), step.at].slice(-MAX_TICKS),
    }
  }
  return { cursor, names, agents }
}

const TOOL_VERB: Readonly<Record<string, string>> = {
  read_file: 'Reading',
  read: 'Reading',
  view: 'Reading',
  cat: 'Reading',
  grep: 'Searching',
  search: 'Searching',
  rg: 'Searching',
  glob: 'Listing',
  ls: 'Listing',
  list: 'Listing',
  read_dependency: 'Reading the other scans',
  shell: 'Running',
  web_search: 'Looking up',
  write_todos: 'Planning',
}

/** A short present-tense phrase for a step: "Reading", "Searching", or the tool's own name. */
export function stepVerb(tool: string): string {
  return TOOL_VERB[tool] ?? tool.replaceAll('_', ' ')
}

/**
 * Steps per bucket over the last `windowMs`, oldest bucket first, for a heartbeat of `buckets`
 * bars. Ticks outside the window are ignored.
 */
export function heartbeat(
  ticks: ReadonlyArray<number>,
  now: number,
  buckets: number,
  windowMs: number,
): ReadonlyArray<number> {
  const counts: number[] = Array.from({ length: buckets }, () => 0)
  const size = windowMs / buckets
  for (const at of ticks) {
    const age = now - at
    if (age < 0 || age >= windowMs) continue
    const index = buckets - 1 - Math.floor(age / size)
    counts[index] = (counts[index] ?? 0) + 1
  }
  return counts
}
