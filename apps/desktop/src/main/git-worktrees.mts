// `import type` only: the tests run this file without a bundler (see validate.mts).
import type { Workspace, Worktree } from '@adamant/desktop-contract'

/**
 * The rules main applies before it runs git for the renderer, kept free of Electron, the
 * filesystem and child processes so each one can be tested on its own. `workspaces.ts` does the
 * fs and git side and decides nothing these functions have not already allowed.
 */

/** One entry of `git worktree list --porcelain`. */
export interface PorcelainWorktree {
  path: string
  /** Full SHA of HEAD; empty for a bare repository, which has none. */
  head: string
  /** Short branch name, or null when HEAD is detached or the entry is bare. */
  branch: string | null
  detached: boolean
  bare: boolean
  locked: boolean
  lockedReason: string | null
  prunable: boolean
  prunableReason: string | null
}

const BRANCH_REF_PREFIX = 'refs/heads/'

function emptyEntry(path: string): PorcelainWorktree {
  return {
    path,
    head: '',
    branch: null,
    detached: false,
    bare: false,
    locked: false,
    lockedReason: null,
    prunable: false,
    prunableReason: null,
  }
}

/**
 * Parses `git worktree list --porcelain`: entries separated by blank lines, the main worktree
 * first. An entry whose path is not absolute is dropped, so nothing later runs git in, or
 * reveals, a path git did not really report.
 */
export function parseWorktreePorcelain(output: string): PorcelainWorktree[] {
  const entries: PorcelainWorktree[] = []
  let current: PorcelainWorktree | null = null
  const finish = (): void => {
    if (current !== null && parseAbsolute(current.path, isWindowsStyle(current.path)) !== null) {
      entries.push(current)
    }
    current = null
  }
  for (const raw of output.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.length === 0) {
      finish()
      continue
    }
    const space = line.indexOf(' ')
    const key = space === -1 ? line : line.slice(0, space)
    const value = space === -1 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      finish()
      current = emptyEntry(value)
      continue
    }
    if (current === null) continue
    if (key === 'HEAD') current.head = value
    else if (key === 'branch') {
      current.branch = value.startsWith(BRANCH_REF_PREFIX)
        ? value.slice(BRANCH_REF_PREFIX.length)
        : value
    } else if (key === 'detached') current.detached = true
    else if (key === 'bare') current.bare = true
    else if (key === 'locked') {
      current.locked = true
      current.lockedReason = value.length > 0 ? value : null
    } else if (key === 'prunable') {
      current.prunable = true
      current.prunableReason = value.length > 0 ? value : null
    }
  }
  finish()
  return entries
}

/** Changed and untracked files in `git status --porcelain` output: one per line. */
export function countStatusLines(output: string): number {
  return output.split('\n').filter((line) => line.trim().length > 0).length
}

const MAX_REF_LENGTH = 200
const REF_CHARACTERS = /^[A-Za-z0-9._/-]+$/
const COMMIT_SHA = /^[0-9a-fA-F]{7,64}$/

/**
 * A conservative subset of `git check-ref-format`. It is narrower than git on purpose: a name
 * that passes cannot be read as an option (no leading `-`), cannot leave its directory once `/`
 * becomes `-` (no `..`, no leading `.`), and holds only characters that are safe in a path and
 * in a sentence shown to the user.
 */
export function isValidBranchName(name: string): boolean {
  if (typeof name !== 'string') return false
  if (name.length < 1 || name.length > MAX_REF_LENGTH) return false
  if (!REF_CHARACTERS.test(name)) return false
  if (name.startsWith('-') || name.startsWith('/')) return false
  if (name.endsWith('/') || name.endsWith('.')) return false
  if (name.includes('..') || name.includes('//') || name.includes('@{')) return false
  // git rejects these per component, not only at the end of the whole name.
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'))
}

/** A branch by the rule above, or an abbreviated or full commit SHA. */
export function isValidBaseRef(ref: string): boolean {
  if (typeof ref !== 'string') return false
  return isValidBranchName(ref) || COMMIT_SHA.test(ref)
}

const CREATED_FROM = /^branch: Created from (.+)$/

/**
 * The branch a branch was created from, read from the subject of its oldest reflog entry
 * (`branch: Created from <base>`). Null when git did not record a branch there: `HEAD` means it
 * started from whatever was checked out, and a commit SHA names no branch.
 */
export function parseBranchSource(reflogSubject: string): string | null {
  const raw = CREATED_FROM.exec(reflogSubject.trim())?.[1]?.trim()
  if (raw === undefined) return null
  const name = raw.replace(/^refs\/(?:heads|remotes)\//, '')
  if (name === 'HEAD' || COMMIT_SHA.test(name)) return null
  return isValidBranchName(name) ? name : null
}

/**
 * `adamant/*` is where the heal agent pushes (`refs/heads/adamant/{run_id}`), so a local
 * worktree never takes a name there. Compared without case because a case-insensitive
 * filesystem stores `Adamant/x` and `adamant/x` as the same loose ref.
 */
export function isReservedBranchName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === 'adamant' || lower.startsWith('adamant/')
}

const SLUG_PART = /^[A-Za-z0-9._-]+$/
const URL_REMOTE = /^(?:https?|ssh|git):\/\/(?:[^/@\s]+@)?[^/\s]+\/(.+)$/
// `git@host:owner/repo`. The host needs two characters so `C:/owner/repo` stays a Windows path.
const SCP_REMOTE = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]{2,}:(?!\/\/)(.+)$/

function isSlugPart(part: string): boolean {
  return SLUG_PART.test(part) && part !== '.' && part !== '..'
}

/**
 * `owner/repo` from an https or ssh remote of the GitHub shape, else null. Whatever else the URL
 * carries (a user, a token, a port) is dropped, so a credential in a remote never reaches the
 * renderer.
 */
export function remoteSlug(url: string): string | null {
  const trimmed = url.trim()
  const match = URL_REMOTE.exec(trimmed) ?? SCP_REMOTE.exec(trimmed)
  const path = match?.[1]
  if (path === undefined) return null
  const parts = path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
  const [owner, repo] = parts
  if (parts.length !== 2 || owner === undefined || repo === undefined) return null
  return isSlugPart(owner) && isSlugPart(repo) ? `${owner}/${repo}` : null
}

interface ParsedPath {
  /** `/` on POSIX, `C:` or `\\server\share` on Windows; lower-cased there. */
  root: string
  segments: string[]
}

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/

/** Whether a path is written the Windows way: a drive letter or a UNC share. */
function isWindowsStyle(path: string): boolean {
  return WINDOWS_DRIVE.test(path) || path.startsWith('\\\\')
}

/** Resolves `.` and `..` the way the OS would; `..` never climbs past `floor` segments. */
function resolveSegments(parts: readonly string[], floor: number): string[] {
  const segments: string[] = []
  for (const part of parts) {
    if (part.length === 0 || part === '.') continue
    if (part === '..') {
      if (segments.length > floor) segments.pop()
      continue
    }
    segments.push(part)
  }
  return segments
}

/** An absolute path split into its root and resolved segments, or null when it is not one. */
function parseAbsolute(path: string, windows: boolean): ParsedPath | null {
  if (path.length === 0 || path.includes('\0')) return null
  if (!windows) {
    if (!path.startsWith('/')) return null
    return { root: '/', segments: resolveSegments(path.split('/'), 0) }
  }
  // Windows compares names without case, so everything is folded before it is compared.
  const lower = path.toLowerCase()
  if (WINDOWS_DRIVE.test(lower)) {
    return { root: lower.slice(0, 2), segments: resolveSegments(lower.slice(2).split(/[\\/]/), 0) }
  }
  if (lower.startsWith('\\\\') || lower.startsWith('//')) {
    // The server and share are the root of a UNC path: `..` cannot climb out of them.
    const segments = resolveSegments(lower.split(/[\\/]/), 2)
    const [server, share] = segments
    if (server === undefined || share === undefined) return null
    return { root: `\\\\${server}\\${share}`, segments: segments.slice(2) }
  }
  return null
}

/** Whether `path` is absolute in either the POSIX or the Windows spelling. */
export function isAbsolutePath(path: string): boolean {
  return typeof path === 'string' && parseAbsolute(path, isWindowsStyle(path)) !== null
}

/**
 * Whether `child` is strictly inside `parent`, after `.` and `..` are resolved. It compares whole
 * segments, so `/a/bc` is not inside `/a/b`, and the two must be written the same way: `parent`
 * decides whether both are read as POSIX or as Windows paths. Symbolic links are not followed
 * here; `workspaces.ts` checks the real paths as well before it touches anything.
 */
export function isPathInside(parent: string, child: string): boolean {
  if (typeof parent !== 'string' || typeof child !== 'string') return false
  const windows = isWindowsStyle(parent)
  // On POSIX a backslash is an ordinary character in a name. A path that carries one is refused
  // outright rather than guessed at, since reading it either way could be wrong for the caller.
  if (!windows && (parent.includes('\\') || child.includes('\\'))) return false
  const outer = parseAbsolute(parent, windows)
  const inner = parseAbsolute(child, windows)
  if (outer === null || inner === null || outer.root !== inner.root) return false
  if (inner.segments.length <= outer.segments.length) return false
  return outer.segments.every((segment, index) => inner.segments[index] === segment)
}

const MAX_DIR_NAME_LENGTH = 200

/** One directory name: anything outside the safe set becomes `-`, and it is never `.` or `..`. */
function safeDirName(name: string, fallback: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, MAX_DIR_NAME_LENGTH)
  return cleaned.length === 0 || /^\.+$/.test(cleaned) ? fallback : cleaned
}

/**
 * Where Adamant puts a new worktree: `<root>/<owner>__<repo>/<branch with / as ->`, or the
 * folder's own name in place of `<owner>__<repo>` for a repository with no GitHub-style origin.
 * Both names are rebuilt from a safe character set, so the result is two levels under `root`
 * whatever the remote, the folder or the branch are called.
 */
export function managedWorktreeDir(
  root: string,
  workspace: Pick<Workspace, 'name' | 'remote'>,
  branch: string,
): string {
  const separator = isWindowsStyle(root) ? '\\' : '/'
  const [owner, repo, ...extra] = (workspace.remote ?? '').split('/')
  const hasSlug =
    owner !== undefined &&
    repo !== undefined &&
    extra.length === 0 &&
    isSlugPart(owner) &&
    isSlugPart(repo)
  const repoDir = hasSlug ? `${owner}__${repo}` : safeDirName(workspace.name, 'repository')
  const leaf = safeDirName(branch.replaceAll('/', '-'), 'worktree')
  return `${root.replace(/[\\/]+$/, '')}${separator}${repoDir}${separator}${leaf}`
}

const MAX_PATH_LENGTH = 4096

/**
 * The saved workspace list: a JSON array of absolute paths. Anything else in the file is
 * dropped, duplicates are dropped, and the list stops at `max`, so a damaged or hand-edited file
 * costs entries rather than a crash.
 */
export function parseWorkspaceRegistry(raw: string | null, max: number): string[] {
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const paths: string[] = []
  for (const entry of parsed) {
    if (paths.length >= max) break
    if (typeof entry !== 'string' || entry.length > MAX_PATH_LENGTH) continue
    if (!isAbsolutePath(entry) || paths.includes(entry)) continue
    paths.push(entry)
  }
  return paths
}

/** Builds the contract's `Worktree` from a porcelain entry. */
export function toWorktree(
  entry: PorcelainWorktree,
  facts: {
    isMain: boolean
    roots: readonly string[]
    dirtyCount: number | null
    sourceBranch: string | null
  },
): Worktree {
  return {
    path: entry.path,
    branch: entry.branch,
    sourceBranch: facts.sourceBranch,
    head: entry.head,
    isMain: facts.isMain,
    // The main checkout is the user's own folder even if it happens to sit under the root.
    managed: !facts.isMain && facts.roots.some((root) => isPathInside(root, entry.path)),
    locked: entry.locked,
    prunable: entry.prunable,
    dirtyCount: facts.dirtyCount,
  }
}

/**
 * Arguments for `git worktree add`. A new branch is `--no-track`: with the default
 * `branch.autoSetupMerge`, starting from a remote-tracking branch would set that remote as
 * upstream, and a later plain `git push` would target it.
 */
export function worktreeAddArgs(input: {
  readonly target: string
  readonly branch: string
  readonly existing: boolean
  readonly baseRef: string | null
}): string[] {
  const args = input.existing
    ? ['worktree', 'add', '--', input.target, input.branch]
    : ['worktree', 'add', '--no-track', '-b', input.branch, '--', input.target]
  if (!input.existing && input.baseRef !== null) args.push(input.baseRef)
  return args
}

/**
 * Why a worktree may not be removed, or null when it may. A worktree whose directory is already
 * gone has nothing left to lose, so it can go without a change count; every other one needs a
 * count of exactly zero.
 */
export function worktreeRemovalRefusal(worktree: Worktree): string | null {
  if (worktree.isMain) return 'The main checkout cannot be removed.'
  if (!worktree.managed) return 'Adamant only removes worktrees it created.'
  if (worktree.locked) return 'That worktree is locked. Unlock it with git first.'
  if (worktree.prunable) return null
  if (worktree.dirtyCount === null) return 'Git could not check that worktree for changes.'
  if (worktree.dirtyCount === 1) return 'Commit or discard its 1 change first.'
  if (worktree.dirtyCount > 0) return `Commit or discard its ${worktree.dirtyCount} changes first.`
  return null
}

// Variables that tell git which repository to act on. Inherited from whatever launched the app,
// they would override the `cwd` every call here depends on.
const REPOSITORY_VARIABLES: readonly string[] = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
]

/**
 * The environment git runs in: the app's own, minus the variables above, plus three settings. A
 * prompt would hang until the timeout, so there is none; a read must not take the index lock
 * from the user's own git; and stderr is matched in English.
 */
export function gitEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    // Windows reads variable names without case.
    if (!REPOSITORY_VARIABLES.includes(key.toUpperCase())) cleaned[key] = value
  }
  return { ...cleaned, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
}

export type GitTask = 'inspect' | 'create' | 'remove'

/** How a git call ended when it did not succeed. */
export type GitFailureKind = 'missing' | 'timeout' | 'failed'

/**
 * One sentence, safe to show, for a git call that failed. stderr is matched against the few
 * failures a user can act on and is never passed through: it can hold paths, remote URLs and
 * whatever a hook printed. `branch` and `baseRef` have already passed the validators above.
 */
export function describeGitFailure(
  task: GitTask,
  failure: { kind: GitFailureKind; stderr: string },
  names: { branch: string | null; baseRef: string | null },
): string {
  if (failure.kind === 'missing') return 'Git is not installed, or it is not on the PATH.'
  if (failure.kind === 'timeout') return 'Git took too long to answer.'
  const stderr = failure.stderr.toLowerCase()
  if (stderr.includes('dubious ownership')) {
    return 'Git does not trust the owner of that folder. Add it to safe.directory first.'
  }
  if (task === 'inspect') {
    return stderr.includes('not a git repository')
      ? 'That folder is not a git repository.'
      : 'Git could not read that repository.'
  }
  if (task === 'create') {
    if (stderr.includes('a branch named') && stderr.includes('already exists')) {
      return names.branch === null
        ? 'A branch with that name already exists.'
        : `A branch named ${names.branch} already exists.`
    }
    if (
      stderr.includes('invalid reference') ||
      stderr.includes('not a valid object name') ||
      stderr.includes('unknown revision')
    ) {
      return names.baseRef === null
        ? 'That repository has no commit to start from yet.'
        : `The base ${names.baseRef} was not found.`
    }
    if (stderr.includes('already checked out') || stderr.includes('already used by worktree')) {
      return 'That branch is already checked out in another worktree.'
    }
    if (stderr.includes('already exists')) return 'The folder for that worktree already exists.'
    return 'Git could not create the worktree.'
  }
  if (stderr.includes('contains modified or untracked files')) {
    return 'Commit or discard its changes first.'
  }
  if (stderr.includes('locked')) return 'That worktree is locked. Unlock it with git first.'
  if (stderr.includes('is a main working tree')) return 'The main checkout cannot be removed.'
  if (stderr.includes('is not a working tree')) return 'That worktree no longer exists.'
  return 'Git could not remove the worktree.'
}
