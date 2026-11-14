// The folder main will create for a new worktree, restated from `managedWorktreeDir` in
// apps/desktop/src/main/git-worktrees.mts so the form can show it before asking. Main computes the
// real one and checks it; tests/electron/renderer/worktree-rules.test.ts holds the two together.
import { type Workspace } from '@adamant/desktop-contract'

const NAME_PART = /^[A-Za-z0-9._-]+$/
const MAX_DIR_NAME_LENGTH = 200

function isNamePart(part: string): boolean {
  return NAME_PART.test(part) && part !== '.' && part !== '..'
}

function safeDirName(name: string, fallback: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, MAX_DIR_NAME_LENGTH)
  return cleaned.length === 0 || /^\.+$/.test(cleaned) ? fallback : cleaned
}

/** `<root>/<owner>__<repo>/<branch with / as ->`, or the folder's name when there is no remote. */
export function managedWorktreeDir(
  root: string,
  workspace: Pick<Workspace, 'name' | 'remote'>,
  branch: string,
): string {
  const windows = /^[A-Za-z]:[\\/]/.test(root) || root.startsWith('\\\\')
  const separator = windows ? '\\' : '/'
  const [owner, repo, ...extra] = (workspace.remote ?? '').split('/')
  const hasSlug =
    owner !== undefined &&
    repo !== undefined &&
    extra.length === 0 &&
    isNamePart(owner) &&
    isNamePart(repo)
  const repoDir = hasSlug ? `${owner}__${repo}` : safeDirName(workspace.name, 'repository')
  const leaf = safeDirName(branch.replaceAll('/', '-'), 'worktree')
  return `${root.replace(/[\\/]+$/, '')}${separator}${repoDir}${separator}${leaf}`
}
