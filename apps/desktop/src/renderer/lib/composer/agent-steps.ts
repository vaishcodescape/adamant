import { type AgentStep } from '@adamant/desktop-contract'

/** What a step did, whichever harness reported it: the tool names differ, the families do not. */
export type StepFamily =
  'read' | 'edit' | 'write' | 'delete' | 'run' | 'search' | 'find' | 'plan' | 'other'

const FAMILY: Readonly<Record<string, StepFamily>> = {
  read_repo_file: 'read',
  read_file: 'read',
  edit_file: 'edit',
  write_file: 'write',
  delete_file: 'delete',
  shell: 'run',
  execute: 'run',
  search: 'search',
  grep: 'search',
  glob: 'find',
  list_files: 'find',
  write_todos: 'plan',
}

export function familyOf(kind: string): StepFamily {
  return FAMILY[kind] ?? 'other'
}

/** The heading for `count` steps of a family: "Edited 3 files", "Ran a command". */
const TITLE: Readonly<Record<Exclude<StepFamily, 'other'>, (count: number) => string>> = {
  read: (n) => (n === 1 ? 'Read a file' : `Read ${n} files`),
  edit: (n) => (n === 1 ? 'Edited a file' : `Edited ${n} files`),
  write: (n) => (n === 1 ? 'Wrote a file' : `Wrote ${n} files`),
  delete: (n) => (n === 1 ? 'Deleted a file' : `Deleted ${n} files`),
  run: (n) => (n === 1 ? 'Ran a command' : `Ran ${n} commands`),
  search: (n) => (n === 1 ? 'Searched the code' : `Searched the code ${n} times`),
  find: (n) => (n === 1 ? 'Looked for files' : `Looked for files ${n} times`),
  plan: (n) => (n === 1 ? 'Updated its plan' : `Updated its plan ${n} times`),
}

/** The short verb in front of each line of a group: "Edit · src/app.ts". */
export const STEP_VERB: Readonly<Record<StepFamily, string>> = {
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  delete: 'Delete',
  run: 'Run',
  search: 'Search',
  find: 'Find',
  plan: 'Plan',
  other: 'Step',
}

/** What the status line says the agent is doing, from the step it took last. */
const DOING: Readonly<Record<StepFamily, string>> = {
  read: 'Reading',
  edit: 'Editing',
  write: 'Writing',
  delete: 'Deleting',
  run: 'Running',
  search: 'Searching',
  find: 'Exploring',
  plan: 'Planning',
  other: 'Working',
}

export interface StepGroup {
  /** The first step's id, stable as later steps join the group. */
  readonly id: number
  readonly family: StepFamily
  readonly title: string
  readonly steps: readonly AgentStep[]
  readonly failed: boolean
}

/**
 * Consecutive steps of one family, as one heading with its steps under it: three edits in a row
 * read as "Edited 3 files". A file touched twice counts once. Steps no family names stay apart.
 */
export function groupSteps(steps: readonly AgentStep[]): StepGroup[] {
  const runs: AgentStep[][] = []
  for (const step of steps) {
    const current = runs.at(-1)
    const first = current?.[0]
    const family = familyOf(step.kind)
    if (
      current !== undefined &&
      first !== undefined &&
      family !== 'other' &&
      familyOf(first.kind) === family
    ) {
      current.push(step)
    } else {
      runs.push([step])
    }
  }
  return runs.map((run) => {
    const first = run[0] as AgentStep
    const family = familyOf(first.kind)
    const count = run.every((step) => step.detail !== null)
      ? new Set(run.map((step) => step.detail)).size
      : run.length
    return {
      id: first.id,
      family,
      title: family === 'other' ? first.label : TITLE[family](count),
      steps: run,
      failed: run.some((step) => step.outcome === 'error'),
    }
  })
}

/**
 * One line for a finished burst of work: "Thought for 24s, read 1 file, ran 11 commands".
 * A file read twice counts once. Commands count each time they ran.
 */
export function thoughtSummary(steps: readonly AgentStep[], elapsedMs: number): string {
  const reads = new Set(
    steps.flatMap((step) =>
      familyOf(step.kind) === 'read' && step.detail !== null ? [step.detail] : [],
    ),
  ).size
  const runs = steps.filter((step) => familyOf(step.kind) === 'run').length
  const parts = [`Thought for ${formatElapsed(elapsedMs)}`]
  if (reads > 0) parts.push(reads === 1 ? 'read 1 file' : `read ${reads} files`)
  if (runs > 0) parts.push(runs === 1 ? 'ran 1 command' : `ran ${runs} commands`)
  return parts.join(', ')
}

/** The verb on the live status line: "Thinking" before the first step, then what it is on. */
export function workingVerb(steps: readonly AgentStep[]): string {
  const last = steps.at(-1)
  return last === undefined ? 'Thinking' : DOING[familyOf(last.kind)]
}

/** "45s", "2m 0s", "1h 3m": how long a turn has been working. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
