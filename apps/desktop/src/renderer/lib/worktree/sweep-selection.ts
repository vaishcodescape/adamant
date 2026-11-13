// What the sweep dialog offers and says. Pure and free of runtime imports.
import type { SweepEntry } from '@adamant/desktop-contract'

export interface SweepGroups {
  /** Safe to remove, with the evidence: what the dialog offers. */
  readonly removable: ReadonlyArray<SweepEntry>
  /** Everything else, each with the reason it stays. */
  readonly kept: ReadonlyArray<SweepEntry>
}

export function groupSweep(entries: ReadonlyArray<SweepEntry>): SweepGroups {
  return {
    removable: entries.filter((entry) => entry.removable),
    kept: entries.filter((entry) => !entry.removable),
  }
}

/** Every removable row starts ticked: the dialog exists to remove them, and each can be unticked. */
export function initialSweepSelection(entries: ReadonlyArray<SweepEntry>): ReadonlySet<string> {
  return new Set(entries.filter((entry) => entry.removable).map((entry) => entry.worktree.path))
}

/**
 * The paths to remove: the ticked ones that are still removable in the latest reading. A row
 * that a re-read moved to Kept is dropped even if it was ticked before.
 */
export function sweepTargets(
  entries: ReadonlyArray<SweepEntry>,
  selected: ReadonlySet<string>,
): string[] {
  return entries
    .filter((entry) => entry.removable && selected.has(entry.worktree.path))
    .map((entry) => entry.worktree.path)
}

function worktrees(count: number): string {
  return count === 1 ? '1 worktree' : `${String(count)} worktrees`
}

/** The confirm button's words: what one press will do. */
export function sweepActionLabel(count: number): string {
  return count === 0 ? 'Remove worktrees' : `Remove ${worktrees(count)}`
}

/** One sentence after a sweep: what went, and what did not. */
export function sweepOutcomeMessage(outcome: {
  readonly removed: ReadonlyArray<string>
  readonly failed: ReadonlyArray<unknown>
}): string {
  const removed = outcome.removed.length
  const failed = outcome.failed.length
  if (failed === 0) return removed === 0 ? 'Nothing was removed.' : `Removed ${worktrees(removed)}.`
  if (removed === 0) return `Could not remove ${worktrees(failed)}.`
  return `Removed ${worktrees(removed)}. Could not remove ${worktrees(failed)}.`
}
