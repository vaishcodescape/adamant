import { execFile } from 'node:child_process'
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { app, dialog, shell, type BrowserWindow, type OpenDialogOptions } from 'electron'
import {
  type CreateWorktreeRequest,
  type RepositoryFolder,
  type Workspace,
  type WorkspaceWorktrees,
  type Worktree,
  type WorktreeListing,
} from '@adamant/desktop-contract'
import {
  countStatusLines,
  describeGitFailure,
  gitEnvironment,
  isPathInside,
  isReservedBranchName,
  isValidBaseRef,
  isValidBranchName,
  managedWorktreeDir,
  parseWorkspaceRegistry,
  parseBranchSource,
  parseWorktreePorcelain,
  remoteSlug,
  toWorktree,
  worktreeAddArgs,
  worktreeRemovalRefusal,
  type GitFailureKind,
  type PorcelainWorktree,
} from './git-worktrees.mjs'

/**
 * The fs and git side of workspaces and worktrees. Every renderer string that reaches this file
 * is matched against something main already knows (the saved folder list, or a path git
 * reported) before it is used, and git only ever runs through `execFile` with an argument
 * array. Nothing here passes `--force`, deletes a branch, or removes a path outside the
 * worktrees root.
 */

const MAX_WORKSPACES = 50
const MAX_CONCURRENT_GIT = 4
const READ_TIMEOUT_MS = 10_000
// Checking out or deleting a large repository takes longer than a read, and a `worktree add`
// killed halfway leaves a half-made folder behind.
const WRITE_TIMEOUT_MS = 120_000
const MAX_BUFFER_BYTES = 4 * 1024 * 1024

type GitResult = { ok: true; stdout: string } | { ok: false; kind: GitFailureKind; stderr: string }

let activeGit = 0
const waitingGit: Array<() => void> = []

/** Holds git to a few processes at once: a listing asks about every worktree of every folder. */
async function withGitSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeGit >= MAX_CONCURRENT_GIT) {
    // The finishing call hands its slot straight to this one, so the count never exceeds the cap.
    await new Promise<void>((resolve) => waitingGit.push(resolve))
  } else {
    activeGit += 1
  }
  try {
    return await task()
  } finally {
    const next = waitingGit.shift()
    if (next) next()
    else activeGit -= 1
  }
}

/** One git process: an argument array handed to `execFile`, never a command line for a shell. */
function execGit(cwd: string, args: readonly string[], timeout: number): Promise<GitResult> {
  return new Promise<GitResult>((resolve) => {
    const options = {
      cwd,
      timeout,
      maxBuffer: MAX_BUFFER_BYTES,
      windowsHide: true,
      env: gitEnvironment(process.env),
    }
    try {
      execFile('git', [...args], options, (error, stdout, stderr) => {
        if (error === null) {
          resolve({ ok: true, stdout })
          return
        }
        // A missing cwd is reported as ENOENT too; only a present one means git is absent.
        const kind: GitFailureKind =
          error.code === 'ENOENT' && existsSync(cwd)
            ? 'missing'
            : error.killed === true
              ? 'timeout'
              : 'failed'
        resolve({ ok: false, kind, stderr })
      })
    } catch {
      // execFile throws at once for an argument it cannot pass on, such as one holding a NUL.
      resolve({ ok: false, kind: 'failed', stderr: '' })
    }
  })
}

function runGit(cwd: string, args: readonly string[], timeout: number): Promise<GitResult> {
  return withGitSlot(() => execGit(cwd, args, timeout))
}

const readGit = (cwd: string, args: readonly string[]): Promise<GitResult> =>
  runGit(cwd, args, READ_TIMEOUT_MS)

export type GitOutput =
  | { ok: true; stdout: string; stderr: string; exitCode: number; truncated: boolean }
  | { ok: false; kind: GitFailureKind; stderr: string }

/**
 * A read for the file and diff layer (workspace-files.ts), through the same slots and the same
 * environment. It differs from `readGit` in two ways: the exit code is part of the answer
 * (`merge-base --is-ancestor` answers no with 1), and output past `maxBytes` is cut and marked
 * rather than treated as a failure, so a huge diff still shows its beginning. `input`, when
 * given, is written to git's stdin, for the commands that read a list from there.
 */
export function readGitOutput(
  cwd: string,
  args: readonly string[],
  maxBytes: number,
  input?: string,
): Promise<GitOutput> {
  return gitOutput(cwd, args, maxBytes, READ_TIMEOUT_MS, input)
}

/**
 * A write for the Changes panel (workspace-git.ts): staging, committing, switching branch. The
 * same slots and environment as a read, with a write's longer time, since a commit runs the
 * repository's hooks.
 */
export function writeGitOutput(
  cwd: string,
  args: readonly string[],
  input?: string,
): Promise<GitOutput> {
  return gitOutput(cwd, args, MAX_BUFFER_BYTES, WRITE_TIMEOUT_MS, input)
}

function gitOutput(
  cwd: string,
  args: readonly string[],
  maxBytes: number,
  timeout: number,
  input: string | undefined,
): Promise<GitOutput> {
  return withGitSlot(
    () =>
      new Promise<GitOutput>((resolve) => {
        const options = {
          cwd,
          timeout,
          maxBuffer: maxBytes,
          windowsHide: true,
          env: gitEnvironment(process.env),
        }
        try {
          const child = execFile('git', [...args], options, (error, stdout, stderr) => {
            if (error === null) {
              resolve({ ok: true, stdout, stderr, exitCode: 0, truncated: false })
              return
            }
            // Node kills git once the buffer is full and hands back what it had read.
            if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
              resolve({ ok: true, stdout, stderr, exitCode: 0, truncated: true })
              return
            }
            if (typeof error.code === 'number' && error.killed !== true) {
              resolve({ ok: true, stdout, stderr, exitCode: error.code, truncated: false })
              return
            }
            const kind: GitFailureKind =
              error.code === 'ENOENT' && existsSync(cwd)
                ? 'missing'
                : error.killed === true
                  ? 'timeout'
                  : 'failed'
            resolve({ ok: false, kind, stderr })
          })
          if (input !== undefined) child.stdin?.end(input)
        } catch {
          resolve({ ok: false, kind: 'failed', stderr: '' })
        }
      }),
  )
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

function pathExists(path: string): boolean {
  // lstat, so a dangling symbolic link still counts as something in the way.
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined
}

let registry: string[] | null = null

function registryPath(): string {
  return join(app.getPath('userData'), 'workspaces.json')
}

function loadRegistry(): string[] {
  if (registry !== null) return registry
  let raw: string | null
  try {
    raw = readFileSync(registryPath(), 'utf8')
  } catch {
    raw = null
  }
  registry = parseWorkspaceRegistry(raw, MAX_WORKSPACES)
  return registry
}

function saveRegistry(next: string[]): void {
  registry = next
  const path = registryPath()
  try {
    mkdirSync(dirname(path), { recursive: true })
    // Write then rename, so a crash mid-write leaves the previous file rather than half a file.
    writeFileSync(`${path}.tmp`, JSON.stringify(next))
    renameSync(`${path}.tmp`, path)
  } catch (cause) {
    console.error('Could not save the workspace list', cause)
  }
}

/** The renderer's string, only if it is exactly a saved workspace. */
function registeredWorkspace(path: string): string {
  const known = loadRegistry().find((entry) => entry === path)
  if (known === undefined) throw new Error('That folder is not in your list.')
  return known
}

/** The saved folders that are still on disk: what the file layer checks a renderer's path against. */
export function registeredWorkspacePaths(): string[] {
  return loadRegistry().filter(isDirectory)
}

function worktreesRoot(): string {
  return join(homedir(), '.adamant', 'worktrees')
}

/** The root as written and as the filesystem resolves it; git may report either spelling. */
function managedRoots(): string[] {
  const root = worktreesRoot()
  try {
    const real = realpathSync(root)
    return real === root ? [root] : [root, real]
  } catch {
    return [root]
  }
}

async function describeWorkspace(path: string): Promise<Workspace> {
  const [branch, remote] = await Promise.all([
    readGit(path, ['symbolic-ref', '--short', '-q', 'HEAD']),
    readGit(path, ['remote', 'get-url', 'origin']),
  ])
  const branchName = branch.ok ? branch.stdout.trim() : ''
  return {
    path,
    name: basename(path),
    remote: remote.ok ? remoteSlug(remote.stdout) : null,
    branch: branchName.length > 0 ? branchName : null,
  }
}

export async function listWorkspaces(): Promise<Workspace[]> {
  return Promise.all(loadRegistry().filter(isDirectory).map(describeWorkspace))
}

// Paths the last listings reported, so a reveal does not need to run git again.
let knownWorktreePaths = new Set<string>()

type ListedEntries =
  { ok: true; entries: PorcelainWorktree[] } | { ok: false; kind: GitFailureKind; stderr: string }

async function listEntries(workspacePath: string): Promise<ListedEntries> {
  const listed = await readGit(workspacePath, ['worktree', 'list', '--porcelain'])
  if (!listed.ok) return listed
  return { ok: true, entries: parseWorktreePorcelain(listed.stdout) }
}

async function dirtyCount(entry: PorcelainWorktree): Promise<number | null> {
  // Neither has a working tree to ask about.
  if (entry.prunable || entry.bare) return null
  const status = await readGit(entry.path, ['status', '--porcelain'])
  return status.ok ? countStatusLines(status.stdout) : null
}

/**
 * The branch a linked worktree was created from, read from its branch's reflog: the oldest entry
 * says `branch: Created from <base>`. Git keeps no real record of a source, so this is a best
 * guess: the reflog can be expired, and a branch made from HEAD or a commit names no base. Null
 * then, and for the main checkout.
 */
async function sourceBranchOf(
  workspacePath: string,
  entry: PorcelainWorktree,
  isMain: boolean,
): Promise<string | null> {
  if (isMain || entry.branch === null) return null
  const log = await readGit(workspacePath, [
    'reflog',
    'show',
    '--format=%gs',
    `refs/heads/${entry.branch}`,
  ])
  if (!log.ok) return null
  // Newest entry first, so the one that created the branch is the last line.
  const oldest = log.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1)
  return oldest === undefined ? null : parseBranchSource(oldest)
}

/** How many branches the new-worktree picker is offered; a repository with more is filtered by git. */
const MAX_BRANCHES = 300

/** Local branch names, sorted; empty when git cannot say, which only hides the extra choices. */
async function localBranches(workspacePath: string): Promise<string[]> {
  const listed = await readGit(workspacePath, [
    'for-each-ref',
    '--format=%(refname:short)',
    `--count=${String(MAX_BRANCHES)}`,
    'refs/heads/',
  ])
  if (!listed.ok) return []
  return listed.stdout
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .toSorted()
}

/** Remote-tracking branch names such as `origin/main`, sorted; empty when git cannot say. */
async function remoteBranchNames(workspacePath: string): Promise<string[]> {
  const listed = await readGit(workspacePath, [
    'for-each-ref',
    '--format=%(refname)',
    `--count=${String(MAX_BRANCHES)}`,
    'refs/remotes/',
  ])
  if (!listed.ok) return []
  return (
    listed.stdout
      .split('\n')
      .map((ref) => ref.trim().replace(/^refs\/remotes\//, ''))
      // `origin/HEAD` points at the default branch; it is not a branch of its own.
      .filter((name) => name.length > 0 && !name.endsWith('/HEAD'))
      .toSorted()
  )
}

async function listGroup(
  workspace: Workspace,
  roots: readonly string[],
): Promise<WorkspaceWorktrees> {
  const listed = await listEntries(workspace.path)
  if (!listed.ok) {
    const error = describeGitFailure('inspect', listed, { branch: null, baseRef: null })
    return { workspace, worktrees: [], branches: [], remoteBranches: [], error }
  }
  const [worktrees, branches, remoteBranches] = await Promise.all([
    Promise.all(
      listed.entries.map(async (entry, index) => {
        const isMain = index === 0
        const [count, sourceBranch] = await Promise.all([
          dirtyCount(entry),
          sourceBranchOf(workspace.path, entry, isMain),
        ])
        return toWorktree(entry, { isMain, roots, dirtyCount: count, sourceBranch })
      }),
    ),
    localBranches(workspace.path),
    remoteBranchNames(workspace.path),
  ])
  return { workspace, worktrees, branches, remoteBranches, error: null }
}

export async function listWorktrees(): Promise<WorktreeListing> {
  const roots = managedRoots()
  const workspaces = await listWorkspaces()
  const groups = await Promise.all(workspaces.map((workspace) => listGroup(workspace, roots)))
  knownWorktreePaths = new Set(
    groups.flatMap((group) => group.worktrees.map((worktree) => worktree.path)),
  )
  return { root: worktreesRoot(), groups }
}

let pickerOpen = false

/** The native folder picker, one at a time: the renderer cannot stack dialogs by asking again. */
async function pickFolder(window: BrowserWindow | null): Promise<string | null> {
  if (pickerOpen) return null
  pickerOpen = true
  try {
    const options: OpenDialogOptions = {
      title: 'Add a repository folder',
      buttonLabel: 'Add folder',
      properties: ['openDirectory'],
    }
    const picked = await (window === null
      ? dialog.showOpenDialog(options)
      : dialog.showOpenDialog(window, options))
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  } finally {
    pickerOpen = false
  }
}

export async function addWorkspace(window: BrowserWindow | null): Promise<Workspace | null> {
  const folder = await pickFolder(window)
  if (folder === null) return null

  const listed = await listEntries(folder)
  if (!listed.ok) {
    throw new Error(describeGitFailure('inspect', listed, { branch: null, baseRef: null }))
  }
  // The first entry is the repository's main checkout, wherever inside it the user pointed.
  const main = listed.entries[0]
  if (main === undefined) throw new Error('That folder is not a git repository.')
  if (main.bare) throw new Error('That repository is bare, so it has no checkout to work in.')
  if (!isDirectory(main.path)) throw new Error('The main checkout of that repository is missing.')

  return registerWorkspace(main.path)
}

function registerWorkspace(path: string): Promise<Workspace> {
  let saved = loadRegistry()
  if (!saved.includes(path)) {
    // Folders that have since been deleted do not count against the cap.
    if (saved.length >= MAX_WORKSPACES) saved = saved.filter(isDirectory)
    if (saved.length >= MAX_WORKSPACES) {
      throw new Error(`You can add at most ${MAX_WORKSPACES} folders. Remove one first.`)
    }
    saveRegistry([...saved, path])
  }
  return describeWorkspace(path)
}

// Where people keep their clones. Each is looked at for `<name>` and `<any>/<name>`, so
// ~/Developer/adamant and ~/code/work/adamant are both found without walking the disk.
const CODE_FOLDERS = [
  'Developer',
  'Projects',
  'projects',
  'code',
  'Code',
  'src',
  'dev',
  'repos',
  'GitHub',
  'Documents/GitHub',
  'workspace',
  'Desktop',
  'Documents',
  '',
]
const MAX_CHILDREN_PER_FOLDER = 200
const CLONE_TIMEOUT_MS = 10 * 60_000

function sameSlug(workspace: Workspace, slug: string): boolean {
  return workspace.remote?.toLowerCase() === slug.toLowerCase()
}

function childDirectories(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .slice(0, MAX_CHILDREN_PER_FOLDER)
      .map((entry) => join(folder, entry.name))
  } catch {
    return []
  }
}

/** A checkout of `owner/name` already on this computer, matched by its origin remote. */
async function findClone(owner: string, name: string): Promise<string | null> {
  const home = homedir()
  const slug = `${owner}/${name}`
  const seen = new Set<string>()
  for (const relative of CODE_FOLDERS) {
    const folder = join(home, relative)
    if (!isDirectory(folder)) continue
    const candidates = [folder, ...childDirectories(folder)]
      .map((parent) => join(parent, name))
      .filter((candidate) => !seen.has(candidate) && isDirectory(join(candidate, '.git')))
    for (const candidate of candidates) {
      seen.add(candidate)
      if (sameSlug(await describeWorkspace(candidate), slug)) return candidate
    }
  }
  return null
}

async function pickCloneParent(window: BrowserWindow | null, slug: string): Promise<string | null> {
  if (pickerOpen) return null
  pickerOpen = true
  try {
    const home = homedir()
    const preferred = ['Developer', 'Projects', 'code']
      .map((folder) => join(home, folder))
      .find(isDirectory)
    const options: OpenDialogOptions = {
      title: `Choose where to clone ${slug}`,
      buttonLabel: 'Clone here',
      defaultPath: preferred ?? home,
      properties: ['openDirectory', 'createDirectory'],
    }
    const picked = await (window === null
      ? dialog.showOpenDialog(options)
      : dialog.showOpenDialog(window, options))
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  } finally {
    pickerOpen = false
  }
}

function cloneWithGh(slug: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      // gh uses the account it is signed in with, so private repositories clone too. The
      // target comes after the slug and is a path main built, never renderer text.
      execFile(
        'gh',
        ['repo', 'clone', slug, target],
        { timeout: CLONE_TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES, windowsHide: true },
        (error) => {
          if (error === null) resolve()
          else if (error.killed === true)
            reject(new Error('Cloning took too long and was stopped.'))
          else reject(new Error('Could not clone. Check gh auth login and repository access.'))
        },
      )
    } catch {
      reject(new Error('Could not clone. Check that the GitHub CLI is installed.'))
    }
  })
}

const cloning = new Map<string, Promise<RepositoryFolder | null>>()

/**
 * The folder for a connected repository: saved, found or cloned. `owner` and `name` come from
 * the API's list of connected repositories, checked by the caller, not from the renderer.
 */
export function openRepositoryFolder(
  window: BrowserWindow | null,
  owner: string,
  name: string,
): Promise<RepositoryFolder | null> {
  const slug = `${owner}/${name}`
  const running = cloning.get(slug.toLowerCase())
  if (running !== undefined) return running
  const task = (async (): Promise<RepositoryFolder | null> => {
    const saved = (await listWorkspaces()).find((workspace) => sameSlug(workspace, slug))
    if (saved !== undefined) return { workspace: saved, source: 'saved' }
    const found = await findClone(owner, name)
    if (found !== null) return { workspace: await registerWorkspace(found), source: 'found' }

    const parent = await pickCloneParent(window, slug)
    if (parent === null) return null
    const target = join(parent, name)
    if (pathExists(target)) {
      if (isDirectory(join(target, '.git')) && sameSlug(await describeWorkspace(target), slug)) {
        return { workspace: await registerWorkspace(target), source: 'found' }
      }
      throw new Error(`${target} already exists and is not a clone of ${slug}.`)
    }
    await cloneWithGh(slug, target)
    return { workspace: await registerWorkspace(target), source: 'cloned' }
  })()
  cloning.set(slug.toLowerCase(), task)
  void task.finally(() => cloning.delete(slug.toLowerCase())).catch(() => undefined)
  return task
}

export function removeWorkspace(path: string): void {
  const saved = loadRegistry()
  if (saved.includes(path)) saveRegistry(saved.filter((entry) => entry !== path))
}

/** Whether `path`, with symbolic links resolved, still sits inside the resolved root. */
function isReallyInsideRoot(path: string): boolean {
  try {
    return isPathInside(realpathSync(worktreesRoot()), realpathSync(path))
  } catch {
    return false
  }
}

export async function createWorktree(request: CreateWorktreeRequest): Promise<Worktree> {
  const workspacePath = registeredWorkspace(request.workspacePath)
  const { branch } = request
  const existing = request.checkout === 'existing'
  // An existing branch is checked out as it is, so there is no base to start from.
  const baseRef = existing ? null : request.baseRef
  const carry = request.carryChanges === true
  if (!isValidBranchName(branch)) throw new Error('That branch name is not valid.')
  if (isReservedBranchName(branch)) {
    throw new Error('Branches under adamant/ are reserved for Adamant’s own heal runs.')
  }
  if (baseRef !== null && !isValidBaseRef(baseRef)) {
    throw new Error('That base branch or commit is not valid.')
  }
  // Uncommitted changes are made against the folder's own HEAD; anywhere else they may not apply.
  if (carry && (existing || baseRef !== null)) {
    throw new Error('Changes can only be carried into a new branch from the current commit.')
  }
  if (!isDirectory(workspacePath)) throw new Error('That folder no longer exists.')

  const root = worktreesRoot()
  const workspace = await describeWorkspace(workspacePath)
  // Started from the current branch, git would record only "Created from HEAD". Naming the
  // branch keeps the source readable later; it is the same commit, since the folder's HEAD is it.
  const startPoint =
    !existing && baseRef === null && workspace.branch !== null && isValidBaseRef(workspace.branch)
      ? workspace.branch
      : baseRef
  const target = managedWorktreeDir(root, workspace, branch)
  if (!isPathInside(root, target)) {
    throw new Error('That worktree would land outside Adamant’s worktrees folder.')
  }
  const parent = dirname(target)
  try {
    mkdirSync(parent, { recursive: true })
  } catch {
    throw new Error('Adamant could not create its worktrees folder.')
  }
  // A symbolic link planted under the root must not carry the new worktree out of it.
  if (!isReallyInsideRoot(parent)) {
    throw new Error('That worktree would land outside Adamant’s worktrees folder.')
  }
  if (pathExists(target)) throw new Error('The folder for that worktree already exists.')

  // `-b` takes the branch as its value and `--` ends the options, so neither the path nor the
  // base can be read as one. The base is omitted for HEAD. An existing branch is the commit-ish
  // after the path, with no `-b`, so git checks it out instead of making one.
  const added = await runGit(
    workspacePath,
    worktreeAddArgs({ target, branch, existing, baseRef: startPoint }),
    WRITE_TIMEOUT_MS,
  )
  if (!added.ok) throw new Error(describeGitFailure('create', added, { branch, baseRef }))

  if (carry) {
    try {
      await carryChanges(workspacePath, target)
    } catch (error) {
      // A worktree without the changes asked for is not what was asked for: undo it whole. The
      // branch was made by this call a moment ago, so deleting it loses nothing.
      await runGit(workspacePath, ['worktree', 'remove', '--force', '--', target], WRITE_TIMEOUT_MS)
      await runGit(workspacePath, ['branch', '-D', '--', branch], WRITE_TIMEOUT_MS)
      throw error
    }
  }

  const listed = await listEntries(workspacePath)
  const entry = listed.ok
    ? listed.entries.find((candidate, index) => index > 0 && candidate.branch === branch)
    : undefined
  if (entry === undefined) {
    // Git made it but the follow-up listing failed; say what is known rather than fail the call.
    knownWorktreePaths.add(target)
    return {
      path: target,
      branch,
      head: '',
      isMain: false,
      managed: true,
      locked: false,
      prunable: false,
      dirtyCount: null,
      sourceBranch: null,
    }
  }
  knownWorktreePaths.add(entry.path)
  return toWorktree(entry, {
    isMain: false,
    roots: managedRoots(),
    dirtyCount: await dirtyCount(entry),
    sourceBranch: await sourceBranchOf(workspacePath, entry, false),
  })
}

const CARRY_FAILED = 'Your uncommitted changes could not be copied into the new worktree.'

/**
 * Copies the folder's uncommitted work into a worktree just made from the same commit, leaving
 * the folder as it was. `stash create` writes the tracked changes as a commit without touching
 * the working tree or the stash list; the worktree shares the object store, so it applies that
 * commit directly. Untracked files git does not ignore are copied one by one, regular files only:
 * a link could point anywhere.
 */
async function carryChanges(source: string, target: string): Promise<void> {
  const snapshot = await runGit(source, ['stash', 'create'], WRITE_TIMEOUT_MS)
  if (!snapshot.ok) throw new Error(CARRY_FAILED)
  const commit = snapshot.stdout.trim()
  if (commit !== '') {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error(CARRY_FAILED)
    const applied = await runGit(target, ['stash', 'apply', '--index', commit], WRITE_TIMEOUT_MS)
    if (!applied.ok) throw new Error(CARRY_FAILED)
  }
  const untracked = await readGitOutput(
    source,
    ['ls-files', '--others', '--exclude-standard', '-z'],
    MAX_BUFFER_BYTES,
  )
  if (!untracked.ok || untracked.exitCode !== 0 || untracked.truncated) {
    throw new Error(CARRY_FAILED)
  }
  for (const name of untracked.stdout.split('\0')) {
    if (name === '') continue
    const from = join(source, name)
    const to = join(target, name)
    if (!isPathInside(source, from) || !isPathInside(target, to)) continue
    const regular = (() => {
      try {
        return lstatSync(from).isFile()
      } catch {
        return false
      }
    })()
    if (!regular) continue
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to, fsConstants.COPYFILE_EXCL)
  }
}

/** The listed worktree with exactly this path, and the saved workspace it belongs to. */
async function findListedWorktree(
  path: string,
): Promise<{ workspacePath: string; entry: PorcelainWorktree; isMain: boolean } | null> {
  const workspaces = loadRegistry().filter(isDirectory)
  const listings = await Promise.all(workspaces.map(listEntries))
  for (const [index, listed] of listings.entries()) {
    const workspacePath = workspaces[index]
    if (!listed.ok || workspacePath === undefined) continue
    const position = listed.entries.findIndex((entry) => entry.path === path)
    const entry = listed.entries[position]
    if (entry !== undefined) return { workspacePath, entry, isMain: position === 0 }
  }
  return null
}

export async function removeWorktree(path: string): Promise<void> {
  const roots = managedRoots()
  if (!roots.some((root) => isPathInside(root, path))) {
    throw new Error('Adamant only removes worktrees it created.')
  }
  const found = await findListedWorktree(path)
  if (found === null) throw new Error('That worktree is not in your list.')
  // Git calls an entry prunable for more reasons than a deleted folder. If the folder is still
  // there its changes cannot be counted, so it is not treated as gone.
  if (found.entry.prunable && pathExists(found.entry.path)) {
    throw new Error('Git reports that worktree as broken. Repair or prune it with git first.')
  }
  // Counted now, not taken from what the renderer last saw.
  const worktree = toWorktree(found.entry, {
    isMain: found.isMain,
    roots,
    dirtyCount: await dirtyCount(found.entry),
    // The refusal below does not use it.
    sourceBranch: null,
  })
  const refusal = worktreeRemovalRefusal(worktree)
  if (refusal !== null) throw new Error(refusal)
  // A directory that is still there must really be under the root, links resolved. One that is
  // already gone has only git's own record left to drop.
  if (pathExists(worktree.path) && !isReallyInsideRoot(worktree.path)) {
    throw new Error('Adamant only removes worktrees it created.')
  }

  // No `--force`: git itself refuses a worktree with modified or untracked files, or a lock.
  const removed = await runGit(
    found.workspacePath,
    ['worktree', 'remove', '--', worktree.path],
    WRITE_TIMEOUT_MS,
  )
  if (!removed.ok) {
    throw new Error(describeGitFailure('remove', removed, { branch: null, baseRef: null }))
  }
  knownWorktreePaths.delete(worktree.path)
}

export async function revealPath(path: string): Promise<void> {
  const known =
    loadRegistry().includes(path) ||
    knownWorktreePaths.has(path) ||
    (await findListedWorktree(path)) !== null
  if (!known) throw new Error('Unknown path')
  shell.showItemInFolder(path)
}
