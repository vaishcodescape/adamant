import { type CreateWorktreeRequest } from '@adamant/desktop-contract'

/**
 * Where a new worktree starts: a new branch from the folder's
 * current commit (clean, or carrying its uncommitted work), a new branch from another branch, or
 * an existing branch checked out as it is.
 */
export type WorktreeSource =
  | { readonly kind: 'current' }
  | { readonly kind: 'carry' }
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'existing'; readonly name: string }

export const CURRENT_SOURCE: WorktreeSource = { kind: 'current' }

export interface WorktreeSourceOption {
  /** Stable select value. `:` cannot appear in a branch name, so ids never collide. */
  readonly id: string
  readonly label: string
  readonly group: 'new' | 'existing'
  readonly source: WorktreeSource
}

export function worktreeSourceId(source: WorktreeSource): string {
  switch (source.kind) {
    case 'current':
      return 'current:'
    case 'carry':
      return 'carry:'
    case 'branch':
      return `branch:${source.name}`
    case 'existing':
      return `existing:${source.name}`
  }
}

/** The saved choice, re-checked: it is read back from disk. */
export function parseWorktreeSource(value: unknown): WorktreeSource {
  if (typeof value !== 'object' || value === null) return CURRENT_SOURCE
  const { kind, name } = value as { kind?: unknown; name?: unknown }
  if (kind === 'carry') return { kind: 'carry' }
  if ((kind === 'branch' || kind === 'existing') && typeof name === 'string' && name.length > 0)
    return { kind, name: name.slice(0, 200) }
  return CURRENT_SOURCE
}

/**
 * The choices for one folder, in picker order: carry (only when there is work to carry), the
 * current branch, the other local branches, then the branches that can be checked out as they
 * are. A branch already checked out somewhere cannot be checked out again, so it is left out of
 * the last group.
 */
export function worktreeSourceOptions(input: {
  readonly currentBranch: string | null
  readonly dirtyCount: number | null
  /** The folder's local branch names. */
  readonly branches: ReadonlyArray<string>
  readonly remoteBranches: ReadonlyArray<string>
  readonly checkedOut: ReadonlySet<string>
}): WorktreeSourceOption[] {
  const here = input.currentBranch ?? 'the current commit'
  const options: WorktreeSourceOption[] = []
  if (input.dirtyCount !== null && input.dirtyCount > 0) {
    const changes = input.dirtyCount === 1 ? '1 change' : `${String(input.dirtyCount)} changes`
    options.push({
      id: 'carry:',
      label: `${here} with your ${changes}`,
      group: 'new',
      source: { kind: 'carry' },
    })
  }
  options.push({ id: 'current:', label: here, group: 'new', source: CURRENT_SOURCE })
  const others = input.branches.filter((name) => name !== input.currentBranch)
  for (const name of others) {
    options.push({
      id: `branch:${name}`,
      label: name,
      group: 'new',
      source: { kind: 'branch', name },
    })
  }

  // A remote branch is only a place to start from: the new branch is made locally from it. A
  // remote ref named like a local branch is skipped, so the ids stay unique.
  const local = new Set(input.branches)
  for (const name of input.remoteBranches) {
    if (local.has(name)) continue
    options.push({
      id: `branch:${name}`,
      label: `${name} (remote)`,
      group: 'new',
      source: { kind: 'branch', name },
    })
  }

  for (const name of others) {
    if (input.checkedOut.has(name)) continue
    options.push({
      id: `existing:${name}`,
      // The closed picker shows only the label, so it has to say which kind this is.
      label: `Check out ${name}`,
      group: 'existing',
      source: { kind: 'existing', name },
    })
  }
  return options
}

/** A choice that no longer fits the folder (its branch went, the work was committed) falls back. */
export function availableSource(
  source: WorktreeSource,
  options: ReadonlyArray<WorktreeSourceOption>,
): WorktreeSource {
  const id = worktreeSourceId(source)
  return options.some((option) => option.id === id) ? source : CURRENT_SOURCE
}

/** The branch a worktree from this source is on: the existing one, or the name typed. */
export function worktreeBranchFor(source: WorktreeSource, typedName: string): string {
  return source.kind === 'existing' ? source.name : typedName.trim()
}

export function worktreeRequest(
  workspacePath: string,
  typedName: string,
  source: WorktreeSource,
): CreateWorktreeRequest {
  const branch = worktreeBranchFor(source, typedName)
  switch (source.kind) {
    case 'existing':
      return { workspacePath, branch, baseRef: null, checkout: 'existing' }
    case 'carry':
      return { workspacePath, branch, baseRef: null, checkout: 'new', carryChanges: true }
    case 'branch':
      return { workspacePath, branch, baseRef: source.name, checkout: 'new' }
    case 'current':
      return { workspacePath, branch, baseRef: null, checkout: 'new' }
  }
}

/**
 * The options whose label contains every word of the query, ignoring case; all of them for an
 * empty query. The order and the groups stay as they were given.
 */
export function filterWorktreeSourceOptions(
  options: ReadonlyArray<WorktreeSourceOption>,
  query: string,
): ReadonlyArray<WorktreeSourceOption> {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0)
  if (words.length === 0) return options
  return options.filter((option) => {
    const label = option.label.toLowerCase()
    return words.every((word) => label.includes(word))
  })
}
