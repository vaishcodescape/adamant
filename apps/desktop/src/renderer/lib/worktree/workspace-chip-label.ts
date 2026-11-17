import { type Workspace, type Worktree } from '@adamant/desktop-contract'
import { worktreeBranchLabel } from '@/lib/worktree/worktree-tier'

export interface WorkspaceChipLabel {
  /** Which glyph leads the chip. */
  readonly icon: 'local' | 'worktree'
  readonly folder: string
  /** The branch the work happens on, or what stands in for it. */
  readonly target: string
  /**
   * The branch the worktree starts from: the chosen base for a new one, and for an existing one
   * the branch git's reflog says it was made from. Null in local mode and when it is not known.
   */
  readonly source: string | null
  /** The chosen worktree is gone from git's list, or its folder is. */
  readonly missing: boolean
}

export interface WorkspaceChipLabelInput {
  readonly workspace: Workspace
  readonly mode: 'local' | 'new-worktree' | 'existing-worktree'
  readonly draftBranch: string
  readonly worktreePath: string | null
  /** The workspace's worktrees, or null while the listing has not arrived. */
  readonly worktrees: ReadonlyArray<Worktree> | null
}

function lastSegment(path: string): string {
  return (
    path
      .split(/[\\/]/)
      .filter((part) => part.length > 0)
      .at(-1) ?? path
  )
}

export function deriveWorkspaceChipLabel(input: WorkspaceChipLabelInput): WorkspaceChipLabel {
  const { workspace } = input
  const folder = workspace.name
  if (input.mode === 'local') {
    return {
      icon: 'local',
      folder,
      target: workspace.branch ?? 'detached HEAD',
      source: null,
      missing: false,
    }
  }
  if (input.mode === 'new-worktree') {
    const draft = input.draftBranch.trim()
    return {
      icon: 'worktree',
      folder,
      target: draft.length > 0 ? draft : 'New worktree',
      source: workspace.branch ?? 'HEAD',
      missing: false,
    }
  }
  if (input.worktreePath === null) {
    return { icon: 'worktree', folder, target: 'Choose a worktree', source: null, missing: false }
  }
  if (input.worktrees === null) {
    // Not listed yet: the folder's own name is the most that is known without asking git.
    return {
      icon: 'worktree',
      folder,
      target: lastSegment(input.worktreePath),
      source: null,
      missing: false,
    }
  }
  const worktree = input.worktrees.find(
    (candidate) => !candidate.isMain && candidate.path === input.worktreePath,
  )
  if (worktree === undefined) {
    return { icon: 'worktree', folder, target: 'Worktree missing', source: null, missing: true }
  }
  return {
    icon: 'worktree',
    folder,
    target: worktreeBranchLabel(worktree),
    source: worktree.sourceBranch,
    missing: worktree.prunable,
  }
}
