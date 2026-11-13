// The rules main enforces before it runs `git worktree add` (apps/desktop/src/main/git-worktrees.mts),
// restated with a reason for each so the form can say why a name is refused while it is typed.
// Main stays the authority; tests/electron/renderer/worktree-rules.test.ts holds the two together.
import { pickFriendlyBranchSuffix } from '@/lib/worktree/random-friendly-name'

const MAX_LENGTH = 200
const ALLOWED_CHARACTERS = /^[A-Za-z0-9._/-]+$/

/**
 * `adamant/*` is where the heal agent pushes (`adamant/{run_id}`), so a local worktree never
 * takes a name there.
 */
export function isReservedWorktreeBranch(value: string): boolean {
  const lower = value.toLowerCase()
  return lower === 'adamant' || lower.startsWith('adamant/')
}

/** Why `value` cannot be a new worktree branch, or null when it can. */
export function worktreeBranchNameError(value: string): string | null {
  if (value.length === 0) return 'Enter a branch name.'
  if (value.length > MAX_LENGTH) {
    return `Branch name is too long (max ${MAX_LENGTH} characters).`
  }
  if (/\s/.test(value)) return "Branch name can't contain spaces."
  if (!ALLOWED_CHARACTERS.test(value)) {
    return 'Branch name can only contain letters, digits and . _ / -'
  }
  if (value.startsWith('-')) return 'Branch name can\'t start with "-".'
  if (value.startsWith('/')) return 'Branch name can\'t start with "/".'
  if (value.endsWith('/')) return 'Branch name can\'t end with "/".'
  if (value.endsWith('.')) return 'Branch name can\'t end with ".".'
  if (value.includes('..')) return 'Branch name can\'t contain "..".'
  if (value.includes('//')) return "Branch name can't contain consecutive slashes."
  for (const part of value.split('/')) {
    if (part.startsWith('.')) return `Branch name part "${part}" can't start with ".".`
    if (part.endsWith('.lock')) return `Branch name part "${part}" can't end with ".lock".`
  }
  if (isReservedWorktreeBranch(value)) {
    return 'Branches under adamant/ are reserved for Adamant’s own heal runs.'
  }
  return null
}

/**
 * A first name for a new worktree branch: the prefix from Settings, then a friendly two-word
 * slug. Not pure (the slug is random), so it is called from an event handler, never while
 * rendering.
 */
export function proposeWorktreeBranch(prefix: string): string {
  return `${prefix}${pickFriendlyBranchSuffix()}`
}
