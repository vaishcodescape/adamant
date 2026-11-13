import { lstatSync, realpathSync, statSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { shell } from 'electron'
import {
  WORKSPACE_FILE_MAX_BYTES,
  type ChangedFile,
  type DirectoryEntry,
  type DirectoryListing,
  type FileSearchResult,
  type SweepEntry,
  type WorkspaceDiff,
  type WorkspaceDiffRequest,
  type WorkspaceFileContent,
  type WorkspaceFolder,
  type WorkspaceStatus,
  type WorkspaceWorktrees,
  type WorktreeSweep,
} from '@adamant/desktop-contract'
import {
  describeGitFailure,
  isAbsolutePath,
  isPathInside,
  parseWorktreePorcelain,
  remoteSlug,
  type GitFailureKind,
} from './git-worktrees.mjs'
import {
  countLines,
  cutAtLineEnd,
  defaultBranchFromOriginHead,
  directoryChildren,
  directorySegments,
  isFullCommitSha,
  joinDiffs,
  looksBinary,
  parseNumstat,
  parseStatusPorcelain,
  relativePathSegments,
  searchPaths,
  splitNul,
  sweepVerdict,
  untrackedFileDiff,
  withLineCounts,
  withUnlistedDirectories,
  type Containment,
  type LineCounts,
} from './workspace-file-rules.mjs'
import { fileRevision, isLosslessUtf8 } from './workspace-file-write-rules.mjs'
import { listWorktrees, readGitOutput, registeredWorkspacePaths } from './workspaces'

/**
 * The fs and git side of the workspace view: status, diffs, the file tree, one file, and the
 * evidence for a worktree sweep. Everything here reads; saves live in workspace-file-writes.ts. Git runs only the subcommands named in
 * this file, none of which writes, stages, resets, cleans or removes, and every folder the
 * renderer names is matched against the saved workspaces and the worktrees git lists for them
 * before anything is read from it.
 */

const SMALL_OUTPUT_BYTES = 256 * 1024
const STATUS_MAX_BYTES = 4 * 1024 * 1024
const LISTING_MAX_BYTES = 16 * 1024 * 1024
const DIFF_MAX_BYTES = 2 * 1024 * 1024
const MAX_STATUS_FILES = 2000
const DIRECTORY_LIMIT = 2000
const SEARCH_LIMIT = 200
// Untracked files are read by main to count and show their lines; past these, they are only named.
const MAX_UNTRACKED_COUNTED = 50
const MAX_UNTRACKED_DIFFS = 50
const UNTRACKED_COUNT_MAX_BYTES = 128 * 1024
const FOLDER_CACHE_MS = 15_000
const LISTING_CACHE_MS = 10_000

const NOT_LISTED = 'That folder is not one of your folders or their worktrees.'
const OUTSIDE = 'That path is not inside the folder.'

// Pathspecs are taken as plain paths (no `:(magic)`), and no program the repository's config
// names runs for a read: the file-system monitor is one git would start on `status`.
const GIT_READ_FLAGS = ['--literal-pathspecs', '-c', 'core.fsmonitor=false'] as const
// A diff driver or a textconv filter is also a program named by the repository's config.
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv'] as const
const LIST_FLAGS = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'] as const

interface GitFailure {
  kind: GitFailureKind
  stderr: string
}

function inspectFailure(failure: GitFailure): Error {
  return new Error(describeGitFailure('inspect', failure, { branch: null, baseRef: null }))
}

interface Output {
  stdout: string
  truncated: boolean
}

/** Stdout of a read that has to succeed, or the sentence for why it did not. */
async function gitOutput(cwd: string, args: readonly string[], maxBytes: number): Promise<Output> {
  const result = await readGitOutput(cwd, args, maxBytes)
  if (!result.ok) throw inspectFailure(result)
  if (result.exitCode !== 0) throw new Error('Git could not read that repository.')
  return { stdout: result.stdout, truncated: result.truncated }
}

/** Stdout of a read whose failure is itself an answer (no branch, no remote), or null. */
async function gitText(cwd: string, args: readonly string[]): Promise<string | null> {
  const result = await readGitOutput(cwd, args, SMALL_OUTPUT_BYTES)
  return result.ok && result.exitCode === 0 && !result.truncated ? result.stdout : null
}

export function realPath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

export interface ResolvedFolder {
  /** The folder with symbolic links resolved: what git runs in and files are read under. */
  root: string
  /** The saved workspace it is, or belongs to. */
  workspacePath: string
  isWorktree: boolean
}

// Resolving a worktree asks git for each workspace's list, and a file pane asks many times.
const folderCache = new Map<string, { folder: ResolvedFolder; expires: number }>()

function rememberFolder(folder: ResolvedFolder): ResolvedFolder {
  folderCache.set(folder.root, { folder, expires: Date.now() + FOLDER_CACHE_MS })
  return folder
}

/**
 * The renderer's folder, only if it is a saved workspace or a worktree git lists for one. Both
 * sides are compared with symbolic links resolved, so a link cannot stand in for a listed
 * folder, and a folder reached through one is still found.
 */
export async function resolveFolder(path: string): Promise<ResolvedFolder> {
  if (!isAbsolutePath(path)) throw new Error(NOT_LISTED)
  const root = realPath(path)
  if (root === null || !isDirectory(root)) throw new Error('That folder is no longer on disk.')
  const workspaces = registeredWorkspacePaths()
  const cached = folderCache.get(root)
  if (
    cached !== undefined &&
    cached.expires > Date.now() &&
    workspaces.includes(cached.folder.workspacePath)
  ) {
    return cached.folder
  }
  folderCache.delete(root)
  for (const workspacePath of workspaces) {
    if (realPath(workspacePath) === root) {
      return rememberFolder({ root, workspacePath, isWorktree: false })
    }
  }
  for (const workspacePath of workspaces) {
    const listed = await gitText(workspacePath, ['worktree', 'list', '--porcelain'])
    if (listed === null) continue
    // The first entry is the workspace's own checkout, which the loop above has compared.
    for (const entry of parseWorktreePorcelain(listed).slice(1)) {
      if (entry.bare || entry.prunable) continue
      if (realPath(entry.path) === root) {
        return rememberFolder({ root, workspacePath, isWorktree: true })
      }
    }
  }
  throw new Error(NOT_LISTED)
}

export async function getWorkspaceFolder(path: string): Promise<WorkspaceFolder> {
  const folder = await resolveFolder(path)
  const [branch, remote] = await Promise.all([
    gitText(folder.root, ['symbolic-ref', '--short', '-q', 'HEAD']),
    gitText(folder.workspacePath, ['remote', 'get-url', 'origin']),
  ])
  const branchName = branch?.trim() ?? ''
  return {
    path,
    name: basename(folder.root),
    workspacePath: folder.workspacePath,
    workspaceName: basename(folder.workspacePath),
    isWorktree: folder.isWorktree,
    branch: branchName.length > 0 ? branchName : null,
    remote: remote === null ? null : remoteSlug(remote),
  }
}

/** NUL-separated output that was cut: everything up to the last whole field. */
function wholeFields(output: Output): string {
  return output.truncated
    ? output.stdout.slice(0, output.stdout.lastIndexOf('\0') + 1)
    : output.stdout
}

/**
 * Where a listed path really is, only while that is still inside the folder. A link that points
 * out of the folder, a path with a name that is not one, and a path that is gone all give null.
 */
function resolveInside(root: string, relative: string): string | null {
  const segments = relativePathSegments(relative)
  if (segments === null) return null
  const real = realPath(join(root, ...segments))
  return real !== null && isPathInside(root, real) ? real : null
}

/** The start of a file as text, or null for a file that is binary, gone or outside the folder. */
async function readTextHead(
  root: string,
  relative: string,
  maxBytes: number,
): Promise<{ text: string; whole: boolean } | null> {
  const real = resolveInside(root, relative)
  if (real === null) return null
  try {
    const handle = await open(real, 'r')
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) return null
      const length = Math.min(stats.size, maxBytes)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      const bytes = buffer.subarray(0, bytesRead)
      if (looksBinary(bytes)) return null
      return { text: bytes.toString('utf8'), whole: stats.size <= maxBytes }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** Untracked files have no numstat, so the lines of the first few small ones are counted here. */
async function countUntracked(root: string, files: readonly ChangedFile[]): Promise<ChangedFile[]> {
  return Promise.all(
    files.map(async (file, index) => {
      if (index >= MAX_UNTRACKED_COUNTED) return file
      const head = await readTextHead(root, file.path, UNTRACKED_COUNT_MAX_BYTES)
      if (head === null || !head.whole) return file
      return { ...file, additions: countLines(head.text), deletions: 0 }
    }),
  )
}

function capped(files: ChangedFile[]): ChangedFile[] {
  return files.length > MAX_STATUS_FILES ? files.slice(0, MAX_STATUS_FILES) : files
}

const NO_COUNTS: ReadonlyMap<string, LineCounts> = new Map()

export async function getWorkspaceStatus(path: string): Promise<WorkspaceStatus> {
  const { root } = await resolveFolder(path)
  const [status, unstaged, staged] = await Promise.all([
    gitOutput(
      root,
      [...GIT_READ_FLAGS, 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
      STATUS_MAX_BYTES,
    ),
    readGitOutput(
      root,
      [...GIT_READ_FLAGS, 'diff', '--numstat', '-z', ...DIFF_FLAGS],
      STATUS_MAX_BYTES,
    ),
    readGitOutput(
      root,
      [...GIT_READ_FLAGS, 'diff', '--cached', '--numstat', '-z', ...DIFF_FLAGS],
      STATUS_MAX_BYTES,
    ),
  ])
  const groups = parseStatusPorcelain(wholeFields(status))
  // The counts are a nicety: a numstat that failed leaves the files listed without them.
  const unstagedCounts = unstaged.ok ? parseNumstat(wholeFields(unstaged)) : NO_COUNTS
  const stagedCounts = staged.ok ? parseNumstat(wholeFields(staged)) : NO_COUNTS
  const truncated =
    status.truncated ||
    groups.staged.length > MAX_STATUS_FILES ||
    groups.changed.length > MAX_STATUS_FILES ||
    groups.untracked.length > MAX_STATUS_FILES
  return {
    staged: withLineCounts(capped(groups.staged), stagedCounts),
    changed: withLineCounts(capped(groups.changed), unstagedCounts),
    untracked: await countUntracked(root, capped(groups.untracked)),
    truncated,
  }
}

/** One untracked file as a diff, and whether it is all of the file. */
async function untrackedDiff(
  root: string,
  relative: string,
): Promise<{ diff: string; whole: boolean }> {
  if (resolveInside(root, relative) === null) return { diff: '', whole: true }
  const head = await readTextHead(root, relative, WORKSPACE_FILE_MAX_BYTES)
  if (head === null) return { diff: untrackedFileDiff(relative, null), whole: true }
  // A file past the limit shows the lines that fit, and the diff is marked as cut.
  const text = head.whole ? head.text : cutAtLineEnd(head.text)
  return { diff: untrackedFileDiff(relative, text), whole: head.whole }
}

export async function getWorkspaceDiff(request: WorkspaceDiffRequest): Promise<WorkspaceDiff> {
  const { root } = await resolveFolder(request.folder)
  const { path, scope } = request
  if (path !== null && relativePathSegments(path) === null) throw new Error(OUTSIDE)
  const only = path === null ? [] : ['--', path]

  const args = [...GIT_READ_FLAGS, 'diff', ...DIFF_FLAGS]
  if (scope === 'staged') args.push('--cached')
  const tracked = await gitOutput(root, [...args, ...only], DIFF_MAX_BYTES)
  if (tracked.truncated) return { diff: cutAtLineEnd(tracked.stdout), truncated: true }
  if (scope === 'staged') return { diff: tracked.stdout, truncated: false }

  // `git diff` leaves out files git does not track, and they are changes all the same.
  const others = await readGitOutput(
    root,
    [...GIT_READ_FLAGS, 'ls-files', '-z', '--others', '--exclude-standard', ...only],
    STATUS_MAX_BYTES,
  )
  if (!others.ok || others.exitCode !== 0) return { diff: tracked.stdout, truncated: false }
  const untracked = splitNul(wholeFields(others))
  const shown = untracked.slice(0, MAX_UNTRACKED_DIFFS)
  const parts = await Promise.all(shown.map((relative) => untrackedDiff(root, relative)))
  const joined = joinDiffs([tracked.stdout, ...parts.map((part) => part.diff)], DIFF_MAX_BYTES)
  return {
    diff: joined.diff,
    truncated:
      joined.truncated ||
      others.truncated ||
      untracked.length > shown.length ||
      parts.some((part) => !part.whole),
  }
}

interface FileListing {
  paths: string[]
  truncated: boolean
}

/** The files git tracks or does not ignore under `directory` (the whole folder for ''). */
async function listFiles(root: string, directory: string): Promise<FileListing> {
  const args: string[] = [...GIT_READ_FLAGS, ...LIST_FLAGS]
  if (directory !== '') args.push('--', `${directory}/`)
  const listed = await gitOutput(root, args, LISTING_MAX_BYTES)
  return { paths: splitNul(wholeFields(listed)), truncated: listed.truncated }
}

export async function listWorkspaceDirectory(
  path: string,
  directory: string,
): Promise<DirectoryListing> {
  const { root } = await resolveFolder(path)
  const segments = directorySegments(directory)
  if (segments === null) throw new Error(OUTSIDE)
  const relative = segments.join('/')
  const listed = await listFiles(root, relative)
  const children = directoryChildren(listed.paths, relative, DIRECTORY_LIMIT)
  // Git's index still names a file that was deleted or moved and not yet committed; the tree
  // shows what is on disk, and the deletion shows under Changes.
  const present = children.entries.filter(
    (entry) =>
      lstatSync(join(root, ...entry.path.split('/')), { throwIfNoEntry: false }) !== undefined,
  )
  const entries = children.truncated
    ? present
    : withUnlistedDirectories(
        present,
        await unlistedDirectories(root, relative, children.entries),
        relative,
      )
  return { entries, truncated: children.truncated || listed.truncated }
}

/**
 * Subdirectories on disk that git listed no file under and does not ignore: empty ones, made in
 * the explorer or by a tool. Links are left out, so a listed name never leads out of the folder.
 */
async function unlistedDirectories(
  root: string,
  relative: string,
  listed: readonly DirectoryEntry[],
): Promise<string[]> {
  const known = new Set(listed.map((entry) => entry.name))
  let names: string[]
  try {
    const dirents = await readdir(relative === '' ? root : join(root, ...relative.split('/')), {
      withFileTypes: true,
    })
    names = dirents
      .filter((dirent) => dirent.isDirectory() && !known.has(dirent.name) && dirent.name !== '.git')
      .map((dirent) => dirent.name)
      .slice(0, DIRECTORY_LIMIT)
  } catch {
    return []
  }
  if (names.length === 0) return []
  const paths = names.map((name) => (relative === '' ? name : `${relative}/${name}`))
  const ignored = await ignoredPaths(root, paths)
  if (ignored === null) return []
  return names.filter((_name, index) => !ignored.has(paths[index] ?? ''))
}

/**
 * Which of the paths git ignores, or null when git could not say. Tracked files are never
 * reported, as `check-ignore` leaves the index's files out.
 */
export async function ignoredPaths(
  root: string,
  paths: readonly string[],
): Promise<Set<string> | null> {
  if (paths.length === 0) return new Set()
  // Paths go in on stdin, NUL-separated, so no name is quoted or read as an option. Each is
  // written as `./path`: check-ignore takes no `--literal-pathspecs`, and a leading `./` keeps a
  // name that starts with `:` from being read as pathspec magic. Git answers in the same form.
  const result = await readGitOutput(
    root,
    ['-c', 'core.fsmonitor=false', 'check-ignore', '--stdin', '-z'],
    SMALL_OUTPUT_BYTES,
    paths.map((path) => `./${path}\0`).join(''),
  )
  // 0: some are ignored; 1: none is.
  if (!result.ok || (result.exitCode !== 0 && result.exitCode !== 1)) return null
  return new Set(splitNul(result.stdout).map((path) => path.replace(/^\.\//, '')))
}

// Search runs on every pause in typing, and the list it filters is the whole folder's.
let searchListing: { root: string; listing: FileListing; expires: number } | null = null

/** Drops the search's cached listing of a folder that changed on disk. */
export function forgetFolderListing(root: string): void {
  if (searchListing?.root === root) searchListing = null
}

export async function searchWorkspaceFiles(path: string, query: string): Promise<FileSearchResult> {
  const { root } = await resolveFolder(path)
  if (query.trim().length === 0) return { paths: [], truncated: false }
  let cached = searchListing
  if (cached === null || cached.root !== root || cached.expires <= Date.now()) {
    const listing = await listFiles(root, '')
    cached = { root, listing, expires: Date.now() + LISTING_CACHE_MS }
    searchListing = cached
  }
  const found = searchPaths(cached.listing.paths, query, SEARCH_LIMIT)
  return { paths: found.paths, truncated: found.truncated || cached.listing.truncated }
}

/**
 * A file the renderer may read or reveal: one git lists in the folder (so not an ignored `.env`
 * and nothing under `.git`), whose real location is still inside the folder. Null means it is
 * listed but gone from disk.
 */
export async function listedFile(root: string, relative: string): Promise<string | null> {
  const segments = relativePathSegments(relative)
  if (segments === null) throw new Error(OUTSIDE)
  const listed = await gitOutput(
    root,
    [...GIT_READ_FLAGS, ...LIST_FLAGS, '--', relative],
    SMALL_OUTPUT_BYTES,
  )
  if (!splitNul(listed.stdout).includes(relative)) {
    throw new Error('That file is not one git lists in this folder.')
  }
  const target = join(root, ...segments)
  const real = realPath(target)
  if (real === null) {
    // A link whose target is gone still exists as a link; it is not a missing file.
    if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
      throw new Error('That file is a link to something that is not there.')
    }
    return null
  }
  if (!isPathInside(root, real)) {
    throw new Error('That file is a link to somewhere outside the folder.')
  }
  return real
}

export async function readWorkspaceFile(
  path: string,
  relative: string,
): Promise<WorkspaceFileContent> {
  const { root } = await resolveFolder(path)
  const real = await listedFile(root, relative)
  if (real === null) return { state: 'missing' }
  const stats = await stat(real)
  if (!stats.isFile()) throw new Error('That is not a file.')
  if (stats.size > WORKSPACE_FILE_MAX_BYTES) {
    return { state: 'too-large', size: stats.size, absolutePath: real }
  }
  const bytes = await readFile(real)
  if (looksBinary(bytes)) return { state: 'binary', size: stats.size, absolutePath: real }
  return {
    state: 'text',
    text: bytes.toString('utf8'),
    size: stats.size,
    absolutePath: real,
    revision: fileRevision(bytes),
    editable: isLosslessUtf8(bytes),
  }
}

export async function revealWorkspaceFile(path: string, relative: string): Promise<void> {
  const { root } = await resolveFolder(path)
  const real = await listedFile(root, relative)
  if (real === null) throw new Error('That file is no longer on disk.')
  shell.showItemInFolder(real)
}

interface DefaultBranch {
  name: string
  /** The local branch and its remote-tracking twin, whichever exist. */
  refs: string[]
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await gitText(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) !== null
}

/** The branch the repository merges into: what `origin/HEAD` names, else `main`, else `master`. */
async function defaultBranchOf(workspacePath: string): Promise<DefaultBranch | null> {
  const originHead = await gitText(workspacePath, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ])
  const named = originHead === null ? null : defaultBranchFromOriginHead(originHead)
  const candidates = [...new Set(named === null ? ['main', 'master'] : [named, 'main', 'master'])]
  for (const name of candidates) {
    const refs: string[] = []
    for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
      if (await refExists(workspacePath, ref)) refs.push(ref)
    }
    if (refs.length > 0) return { name, refs }
  }
  return null
}

/**
 * Whether `head` is already reachable from the default branch, locally or as last fetched.
 * `merge-base --is-ancestor` answers 0 for yes and 1 for no; anything else is not an answer.
 */
async function containmentOf(
  workspacePath: string,
  head: string,
  refs: readonly string[],
): Promise<Containment> {
  if (!isFullCommitSha(head)) return 'unknown'
  let unanswered = false
  for (const ref of refs) {
    const result = await readGitOutput(
      workspacePath,
      ['merge-base', '--is-ancestor', head, ref],
      SMALL_OUTPUT_BYTES,
    )
    if (result.ok && result.exitCode === 0) return 'contained'
    if (!result.ok || result.exitCode !== 1) unanswered = true
  }
  return unanswered ? 'unknown' : 'not-contained'
}

function folderExists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined
}

async function sweepGroup(group: WorkspaceWorktrees): Promise<SweepEntry[]> {
  const linked = group.worktrees.filter((worktree) => !worktree.isMain)
  if (linked.length === 0) return []
  const base = await defaultBranchOf(group.workspace.path)
  return Promise.all(
    linked.map(async (worktree): Promise<SweepEntry> => {
      // Asked only where the answer decides it: a clean worktree Adamant created.
      const compared =
        base !== null &&
        worktree.managed &&
        !worktree.locked &&
        !worktree.prunable &&
        worktree.dirtyCount === 0
      const containment = compared
        ? await containmentOf(group.workspace.path, worktree.head, base.refs)
        : 'unknown'
      const verdict = sweepVerdict({
        worktree,
        folderExists: folderExists(worktree.path),
        defaultBranch: base?.name ?? null,
        containment,
      })
      return {
        worktree,
        workspacePath: group.workspace.path,
        workspaceName: group.workspace.name,
        defaultBranch: base?.name ?? null,
        removable: verdict.removable,
        reason: verdict.reason,
      }
    }),
  )
}

/**
 * Judges every linked worktree for a sweep. It removes nothing: the renderer asks for each
 * removal through `removeWorktree`, which checks the worktree again when it runs.
 */
export async function getWorktreeSweep(): Promise<WorktreeSweep> {
  const listing = await listWorktrees()
  const groups = await Promise.all(listing.groups.map(sweepGroup))
  return { entries: groups.flat() }
}
