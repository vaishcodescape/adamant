import { type Worktree } from '@adamant/desktop-contract'

export type WorktreeTier =
  'checkout' | 'missing' | 'external' | 'locked' | 'unknown' | 'clean' | 'changes'

export interface WorktreeTierView {
  readonly tier: WorktreeTier
  readonly label: string
  /** One sentence on what the pill means for removing the worktree. */
  readonly tooltip: string
}

export function changeCountLabel(count: number): string {
  return count === 1 ? '1 change' : `${count} changes`
}

/** The one pill a row leads with. The order is the order in which the facts stop mattering. */
export function worktreeTier(worktree: Worktree): WorktreeTierView {
  if (worktree.isMain) {
    return {
      tier: 'checkout',
      label: 'Checkout',
      tooltip: 'The folder you added. Adamant never removes it.',
    }
  }
  if (worktree.prunable) {
    return {
      tier: 'missing',
      label: 'Missing',
      tooltip: 'Its folder is gone. Removing it clears the record git still keeps.',
    }
  }
  if (!worktree.managed) {
    return {
      tier: 'external',
      label: 'External',
      tooltip: 'Created outside Adamant, so Adamant does not remove it.',
    }
  }
  if (worktree.locked) {
    return {
      tier: 'locked',
      label: 'Locked',
      tooltip: 'Locked in git. Unlock it before removing it.',
    }
  }
  if (worktree.dirtyCount === null) {
    return {
      tier: 'unknown',
      label: 'Unknown',
      tooltip: 'Git could not check this worktree for changes.',
    }
  }
  if (worktree.dirtyCount === 0) {
    return {
      tier: 'clean',
      label: 'Clean',
      tooltip: 'No changed or untracked files. Removing it loses nothing.',
    }
  }
  return {
    tier: 'changes',
    label: changeCountLabel(worktree.dirtyCount),
    tooltip: 'Changed or untracked files. Commit or discard them before removing it.',
  }
}

/**
 * The change count as a quiet fact beside a pill that says something else (Checkout, External,
 * Locked), or null when the pill already carries it or there is nothing to say.
 */
export function worktreeChangesFact(worktree: Worktree): string | null {
  const { tier } = worktreeTier(worktree)
  if (tier !== 'checkout' && tier !== 'external' && tier !== 'locked') return null
  if (worktree.dirtyCount === null || worktree.dirtyCount === 0) return null
  return changeCountLabel(worktree.dirtyCount)
}

/** The branch, or what stands in for one when HEAD is detached. */
export function worktreeBranchLabel(worktree: Pick<Worktree, 'branch' | 'head'>): string {
  if (worktree.branch !== null) return worktree.branch
  return worktree.head.length > 0 ? `detached at ${worktree.head.slice(0, 7)}` : 'no branch'
}

/**
 * Why main will refuse to remove this worktree, or null when it will not. The same rule and the
 * same sentences as `worktreeRemovalRefusal` in apps/desktop/src/main/git-worktrees.mts, which
 * decides; tests/electron/renderer/worktree-rules.test.ts holds the two together.
 */
export function worktreeRemoveBlockedReason(worktree: Worktree): string | null {
  if (worktree.isMain) return 'The main checkout cannot be removed.'
  if (!worktree.managed) return 'Adamant only removes worktrees it created.'
  if (worktree.locked) return 'That worktree is locked. Unlock it with git first.'
  if (worktree.prunable) return null
  if (worktree.dirtyCount === null) return 'Git could not check that worktree for changes.'
  if (worktree.dirtyCount > 0) {
    return `Commit or discard its ${changeCountLabel(worktree.dirtyCount)} first.`
  }
  return null
}

/** Rows whose branch or path contains the query, without case. An empty query keeps them all. */
export function filterWorktrees(
  worktrees: ReadonlyArray<Worktree>,
  query: string,
): ReadonlyArray<Worktree> {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return worktrees
  return worktrees.filter(
    (worktree) =>
      (worktree.branch ?? '').toLowerCase().includes(needle) ||
      worktree.path.toLowerCase().includes(needle),
  )
}
