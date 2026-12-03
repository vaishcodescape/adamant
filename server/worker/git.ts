import { type ConflictRepair } from '@adamant/contract'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { chownTree, sandboxOwner, type FileOwner } from '../sandbox/owner.ts'
import { redactText } from '../shared/redact.ts'
import { relativeInsideRoot } from '../shared/worktree-path.ts'
import { SANDBOX_OWNED_PATHS } from './sandbox-profile.ts'

/**
 * Allowlisted git. The model never reaches this class directly: the graph
 * calls the gateway in server/agent/tools.ts, which calls a GitProvider built
 * on top of this. Rules: docs/backend-architecture.md#git-graph-worker.
 *
 * The push refspec is computed here from the run id. Nothing the model
 * produces can change which ref is written.
 */
export type ExecResult = { code: number; stdout: string; stderr: string }

export type ExecGit = (
  args: readonly string[],
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    input?: string
    /** The user git runs as. Absent: the worker's own. */
    runAs?: FileOwner
  },
) => Promise<ExecResult>

const ALLOWED_SUBCOMMANDS = new Set([
  'init',
  'remote',
  'worktree',
  'config',
  'fetch',
  'checkout',
  'switch',
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'add',
  'apply',
  'commit',
  // Trusted conflict preparation; none accept commands or refs chosen by the model.
  'merge-tree',
  'write-tree',
  'commit-tree',
  'push',
  'reset',
  'clean',
  // Read-only, for the agent's list_files and search tools.
  'ls-files',
  'grep',
])

/** Flags that turn an allowed subcommand into a denied operation. */
const DENIED_FLAGS = new Set([
  '--force',
  '--force-with-lease',
  '--force-if-includes',
  '--mirror',
  '--delete',
  '--prune',
  '--all',
  '--tags',
  '--exec',
  '--upload-pack',
  '--receive-pack',
])

const MAX_OUTPUT_CHARS = 256 * 1024
const DEFAULT_TIMEOUT_MS = 120_000
/** A source file larger than this is cut; the prompt only shows a window of it. */
const MAX_READ_BYTES = 256 * 1024

// Full object ids only. Anything else could be read as an option by
// `fetch` / `checkout`, and a short id cannot be fetched by want.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/** One heal at a time per mirror, so two runs cannot init the same bare repo. */
const mirrorLocks = new Map<string, Promise<unknown>>()

function withMirrorLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = mirrorLocks.get(key) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  mirrorLocks.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

/**
 * Older than this, a git lock file in a mirror is left from a process that died: git removes
 * its own when it exits, and a shallow fetch of one commit takes seconds. The age, not the
 * in-process mirror lock alone, decides, because another worker process may share the root.
 */
export const STALE_GIT_LOCK_MS = 2 * 60 * 1000

/** Removes the top-level *.lock files in a bare mirror that are older than STALE_GIT_LOCK_MS. */
export async function removeStaleGitLocks(
  mirror: string,
  now = Date.now(),
  staleMs = STALE_GIT_LOCK_MS,
): Promise<string[]> {
  const names = await fs.readdir(mirror).catch(() => [] as string[])
  const removed: string[] = []
  for (const name of names.filter((entry) => entry.endsWith('.lock'))) {
    const file = path.join(mirror, name)
    const stats = await fs.lstat(file).catch(() => null)
    if (!stats?.isFile() || now - stats.mtimeMs < staleMs) continue
    await fs.rm(file, { force: true })
    removed.push(name)
  }
  return removed
}

const SAFE_REPO_SEGMENT = /^[A-Za-z0-9._-]+$/
const UNAMBIGUOUS_MIRROR_SEGMENT = /^[A-Za-z0-9._]+$/
const SAFE_HOSTNAME = /^[A-Za-z0-9.-]+(?::\d{1,5})?$/

function assertSafeRepoSegment(label: string, value: string): void {
  if (!SAFE_REPO_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new GitDeniedError(`Invalid repository ${label}: must be a single path-safe segment.`)
  }
}

export function mirrorDirectory(root: string, owner: string, name: string): string {
  assertSafeRepoSegment('owner', owner)
  assertSafeRepoSegment('name', name)
  const resolvedRoot = path.resolve(root)
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_')
  const ambiguous =
    !UNAMBIGUOUS_MIRROR_SEGMENT.test(owner) || !UNAMBIGUOUS_MIRROR_SEGMENT.test(name)
  const dirName = ambiguous
    ? `${safe(owner)}-${safe(name)}-${createHash('sha256').update(`${owner}\0${name}`).digest('hex').slice(0, 12)}.git`
    : `${safe(owner)}-${safe(name)}.git`
  const candidate = path.resolve(resolvedRoot, dirName)
  const rel = path.relative(resolvedRoot, candidate)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new GitDeniedError('Computed mirror directory escapes mirrorRoot.')
  }
  return candidate
}

function assertCommitSha(sha: string): void {
  if (!COMMIT_SHA.test(sha)) {
    throw new GitDeniedError('Expected a full commit SHA.')
  }
}

export class GitDeniedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitDeniedError'
  }
}

export class GitCommandError extends Error {
  readonly code: number

  constructor(message: string, code: number) {
    super(message)
    this.name = 'GitCommandError'
    this.code = code
  }
}

export function assertAllowed(args: readonly string[]): void {
  const subcommand = args[0]
  if (!subcommand || !ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new GitDeniedError(`git ${subcommand ?? '(none)'} is not on the allowlist.`)
  }

  for (const arg of args) {
    // `push -f` and `clean -f` differ: force-push is denied, cleaning the run's
    // own worktree is not, so short flags are judged per subcommand below.
    if (DENIED_FLAGS.has(arg)) {
      throw new GitDeniedError(`git ${subcommand} ${arg} is denied.`)
    }
    if (arg.startsWith('--upload-pack=') || arg.startsWith('--receive-pack=')) {
      throw new GitDeniedError(`git ${subcommand} ${arg} is denied.`)
    }
  }

  if (subcommand === 'push') {
    assertPushRefspecs(args)
  }
}

/**
 * `push` carries its destructive spellings in the refspec, not only in flags:
 * a leading `+` on any refspec forces, and an empty source (`:refs/heads/x`)
 * deletes the remote ref. Both are judged here rather than by matching the one
 * spelling the agent happens to emit.
 */
function assertPushRefspecs(args: readonly string[]): void {
  for (const arg of args.slice(1)) {
    // Short forms of --force / --delete. They mean other things elsewhere
    // (`clean -fd` is allowed), so they are only denied for push.
    if (arg === '-f') {
      throw new GitDeniedError('Force pushing is denied.')
    }
    if (arg === '-d') {
      throw new GitDeniedError('Deleting a remote ref is denied.')
    }
    if (arg.startsWith('--force-with-lease=')) {
      if (!/^--force-with-lease=refs\/heads\/adamant\/[a-zA-Z0-9_.-]+:[0-9a-fA-F]{40}$/.test(arg)) {
        throw new GitDeniedError(
          `git push ${arg} is denied: only agent branch leases with full SHAs are allowed.`,
        )
      }
      continue
    }
    if (arg.startsWith('-')) continue
    if (arg.startsWith('+')) {
      throw new GitDeniedError('Force pushing is denied.')
    }
    if (arg.startsWith(':')) {
      throw new GitDeniedError('Deleting a remote ref is denied.')
    }
  }
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? text.slice(-MAX_OUTPUT_CHARS) : text
}

export const execGit: ExecGit = (args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.runAs ? { uid: options.runAs.uid, gid: options.runAs.gid } : {}),
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, DEFAULT_TIMEOUT_MS)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout = truncate(stdout + chunk)
    })
    child.stderr.on('data', (chunk: string) => {
      stderr = truncate(stderr + chunk)
    })
    child.on('error', (error: Error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        stderr = truncate(`${stderr}\ngit ${args[0]} timed out after ${DEFAULT_TIMEOUT_MS}ms`)
      }
      resolve({ code: code ?? -1, stdout, stderr })
    })

    // A child that exits before draining its stdin (not a repository, patch
    // refused early) fails the pending write with EPIPE. Unhandled, that is an
    // uncaught exception that takes the worker down with every heal in
    // flight; the exit code already says what went wrong.
    child.stdin.on('error', () => {})

    if (options.input !== undefined) {
      child.stdin.end(options.input)
    } else {
      child.stdin.end()
    }
  })

/**
 * Git credential helper. Windows cannot run a `#!/bin/sh` file, so the helper
 * is a cmd shim that prints the token from the environment and never writes it.
 */
export function askpassScript(platform: NodeJS.Platform = process.platform): {
  readonly filename: string
  readonly body: string
} {
  if (platform === 'win32') {
    const node = process.execPath.replace(/"/g, '')
    return {
      filename: 'askpass.cmd',
      body: `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${node}" -e "process.stdout.write(process.env.ADAMANT_GIT_TOKEN||'')"\r\n`,
    }
  }
  return {
    filename: 'askpass.sh',
    body: '#!/bin/sh\nprintf %s "$ADAMANT_GIT_TOKEN"\n',
  }
}

export interface GitProcessEnvOptions {
  readonly platform?: NodeJS.Platform
  /** `null` means the parent has no PATH. Omitted uses `process.env.PATH`. */
  readonly path?: string | null
}

/** Environment for a heal's git child. Global config and hooks stay off. */
export function gitProcessEnv(home: string, options?: GitProcessEnvOptions): NodeJS.ProcessEnv {
  const platform = options?.platform ?? process.platform
  const pathEnv = options?.path === undefined ? (process.env.PATH ?? null) : options.path
  // `/dev/null` is not a file Windows can open. An empty PATH is left empty there:
  // inventing `/usr/bin` would hide that git was not on PATH.
  const nullFile = platform === 'win32' ? 'NUL' : '/dev/null'
  return {
    PATH: pathEnv ?? (platform === 'win32' ? '' : '/usr/bin:/bin'),
    HOME: home,
    // Windows Git reads USERPROFILE when HOME is unset and would load the user's hooks.
    USERPROFILE: home,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullFile,
    GIT_ADVICE: '0',
    // Hooks run on this host, outside the sandbox, with the askpass token
    // in reach. The worktree is shared with the container, so nothing that
    // ends up under `.git/hooks` or in `core.hooksPath` may execute here.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: nullFile,
  }
}

export interface GitWorkspaceOptions {
  readonly runId: string
  readonly dir: string
  readonly owner: string
  readonly name: string
  /** Minted per call. Never written to `.git/config` or to any file. */
  readonly token: () => Promise<string>
  readonly exec?: ExecGit
  readonly hostname?: string
  /**
   * One bare clone shared by every heal of this repository. The token is used
   * only on the fetch into that mirror, then the run checks out from it.
   */
  readonly mirrorRoot?: string
  /**
   * Who git runs as, and so who owns the checkout and the mirror. Absent: the sandbox's user
   * when the worker is root (`sandboxOwner`), otherwise the worker itself. Null: the worker.
   */
  readonly runAs?: FileOwner | null
}

/**
 * One detached worktree per run. Credentials reach git through a one-shot
 * `GIT_ASKPASS` helper and an environment variable on that one child process,
 * so no token is ever written to the repository or left on disk with it.
 *
 * A root worker runs git as the sandbox's user. The checkout then belongs to the user the
 * install and the tests run as, as it does wherever the worker is not root, and no git child
 * holds root while it reads a tree a container has written to.
 */
export class GitWorkspace {
  private readonly options: GitWorkspaceOptions
  private readonly exec: ExecGit
  private readonly runAs: FileOwner | null
  private askpassPath: string | null = null
  private mirrorPath: string | null = null
  /** The worktree's own git directory inside the mirror. Null before the checkout exists. */
  private gitDir: string | null = null
  private baseSha: string | null = null
  private conflictRepair: ConflictRepair | undefined

  constructor(options: GitWorkspaceOptions) {
    assertSafeRepoSegment('owner', options.owner)
    assertSafeRepoSegment('name', options.name)
    if (options.hostname !== undefined && !SAFE_HOSTNAME.test(options.hostname)) {
      throw new GitDeniedError('Invalid git remote hostname.')
    }
    this.options = options
    this.exec = options.exec ?? execGit
    this.runAs = options.runAs === undefined ? sandboxOwner() : options.runAs
  }

  get dir(): string {
    return this.options.dir
  }

  get agentBranch(): string {
    return `adamant/${this.options.runId}`
  }

  get remoteUrl(): string {
    const host = this.options.hostname ?? 'github.com'
    return `https://x-access-token@${host}/${this.options.owner}/${this.options.name}.git`
  }

  async init(): Promise<void> {
    // A worker that died mid-run leaves this run's worktree behind, and the
    // retry would then fail on `remote add`. The path is this run's own.
    await fs.rm(this.options.dir, { recursive: true, force: true })
    this.gitDir = null
    if (this.options.mirrorRoot) {
      // The checkout is a worktree of the mirror, created once the commit is fetched.
      const mirror = await this.ensureMirror()
      await this.run(['worktree', 'prune'], { cwd: mirror }).catch(() => undefined)
      return
    }
    await fs.mkdir(this.options.dir, { recursive: true })
    await this.own(this.options.dir)
    await this.run(['init', '--quiet'])
    await this.run(['config', 'user.name', 'adamant[bot]'])
    await this.run(['config', 'user.email', 'adamant[bot]@users.noreply.github.com'])
    await this.run(['config', 'commit.gpgsign', 'false'])
    await this.run(['remote', 'add', 'origin', this.remoteUrl])
    // Never part of a candidate, and kept whole across the resets between them.
    const info = path.join(this.options.dir, '.git', 'info')
    await fs.mkdir(info, { recursive: true })
    await fs.appendFile(path.join(info, 'exclude'), `${SANDBOX_OWNED_PATHS.join('\n')}\n`)
  }

  /** Shallow fetch of one commit. A full clone per run is the slow path. */
  async fetchSha(sha: string): Promise<void> {
    assertCommitSha(sha)
    if (!this.options.mirrorRoot) {
      await this.run(['fetch', '--depth', '1', '--quiet', 'origin', sha], { authenticated: true })
      return
    }
    const mirror = await this.ensureMirror()
    // Heals of one repository share the mirror. Its fetch and worktree add took no lock, so two
    // at once failed on each other's shallow.lock; and one a worker died in left the lock behind,
    // failing every later heal of the repository. They now take turns, and clear what a killed
    // git process left first.
    const added = await withMirrorLock(mirror, async () => {
      await removeStaleGitLocks(mirror)
      // The secret stays on this child. The mirror's remote URL keeps the username placeholder.
      await this.run(['fetch', '--depth', '1', '--quiet', 'origin', sha], {
        authenticated: true,
        cwd: mirror,
      })
      if (this.gitDir !== null) return false
      // Made here and not by `worktree add`: a git that is not root cannot create a folder
      // beside the other runs' checkouts. git accepts a directory that is there and empty.
      await fs.mkdir(this.options.dir, { recursive: true })
      await this.own(this.options.dir)
      await this.run(['worktree', 'add', '--detach', this.options.dir, sha], { cwd: mirror })
      await this.pinGitDir(mirror)
      return true
    })
    if (added) {
      await this.configureCheckout()
      return
    }
    await this.run(['fetch', '--depth', '1', '--quiet', mirror, sha])
  }

  /**
   * Finds the worktree's git directory while only the worker has written to the worktree,
   * and holds every later command to it. The worktree's `.git` is a file naming that
   * directory, so the sandbox's read-only `.git` mount does not cover it, and a test that
   * replaced it would have `commit` and `push` (and the installation token) answer to a
   * repository and a config of its own making. Fails closed when the directory is not this
   * mirror's.
   */
  private async pinGitDir(mirror: string): Promise<void> {
    const pointer = await fs.readFile(path.join(this.options.dir, '.git'), 'utf8').catch(() => '')
    const named = /^gitdir: (.+)$/m.exec(pointer)?.[1]?.trim()
    const real = (target: string) => fs.realpath(target).catch(() => null)
    const home = await real(mirror)
    const gitDir = named ? await real(path.resolve(this.options.dir, named)) : null
    if (home === null || gitDir === null || path.dirname(gitDir) !== path.join(home, 'worktrees')) {
      throw new GitDeniedError("The checkout's git directory is not inside its mirror.")
    }
    this.gitDir = gitDir
  }

  /**
   * What a git command run on this checkout from outside this class must carry, so it reads
   * the same repository this class does and not whatever the checkout's `.git` names by then.
   * Empty before the checkout exists, and where `.git` is a directory the sandbox cannot write.
   */
  checkoutEnv(): Record<string, string> {
    return this.gitDir === null
      ? {}
      : { GIT_DIR: this.gitDir, GIT_WORK_TREE: path.resolve(this.options.dir) }
  }

  /** Hands a path the worker made to the user git runs as. Links are never followed. */
  private async own(target: string): Promise<void> {
    if (this.runAs) await fs.lchown(target, this.runAs.uid, this.runAs.gid)
  }

  async checkout(sha: string): Promise<void> {
    assertCommitSha(sha)
    await this.run(['checkout', '--quiet', '--detach', sha])
    this.baseSha = sha
  }

  /** Bounded ancestry is needed to compute a real three-way merge, rather than guess from two files. */
  async fetchConflictHistory(repair: ConflictRepair): Promise<void> {
    assertCommitSha(repair.sourceSha)
    assertCommitSha(repair.targetSha)
    await this.run(
      [
        'fetch',
        '--depth',
        '200',
        '--no-tags',
        '--quiet',
        'origin',
        repair.sourceSha,
        repair.targetSha,
      ],
      { authenticated: true },
    )
  }

  /** Private synthetic snapshot, discarded before publication. Published ancestry contains only the clean resolution. */
  async prepareConflictSnapshot(repair: ConflictRepair): Promise<void> {
    const merged = await this.run(
      ['merge-tree', '--write-tree', repair.sourceSha, repair.targetSha],
      { allowedExitCodes: [1] },
    )
    if (merged.code === 0)
      throw new Error(
        repair.prNumber === undefined
          ? 'These branches no longer have merge conflicts.'
          : 'The PR no longer has merge conflicts. Refresh repository activity.',
      )
    const tree = merged.stdout.split('\n')[0]?.trim() ?? ''
    assertCommitSha(tree)
    const kinds = [...merged.stdout.matchAll(/CONFLICT \(([^)]+)\):/g)].map((match) => match[1])
    if (kinds.length === 0 || kinds.some((kind) => kind !== 'content' && kind !== 'add/add'))
      throw new Error(
        'This conflict needs manual review: only text content conflicts are repaired automatically.',
      )
    const snapshot = (
      await this.run(['commit-tree', tree, '-m', 'Private conflict investigation snapshot'])
    ).stdout.trim()
    assertCommitSha(snapshot)
    await this.checkout(snapshot)
    this.conflictRepair = repair
  }

  async assertConflictResolved(): Promise<void> {
    if (!this.conflictRepair) return
    const markers = await this.run(
      ['grep', '--cached', '-n', '-e', '^<<<<<<< ', '-e', '^>>>>>>> ', '--'],
      { allowedExitCodes: [1] },
    )
    if (markers.code === 0)
      throw new Error('Conflict markers remain. Resolve all text conflicts before validation.')
  }

  /**
   * Reset to the base commit, then apply. Resetting first is what keeps a
   * second candidate independent of the first.
   */
  async applyPatch(patch: string): Promise<void> {
    await this.resetToBase()
    // git rejects a last hunk without its newline as a corrupt patch, and
    // `--recount` ignores hunk-header line counts, which models often get wrong.
    const input = patch.endsWith('\n') ? patch : `${patch}\n`
    await this.run(['apply', '--index', '--recount', '--whitespace=nowarn', '-'], { input })
  }

  /**
   * Commits exactly the candidate, which `apply --index` staged. Staging the
   * whole tree would also commit whatever install and tests wrote that the repo
   * does not ignore (coverage, reports, build output) into the merged PR.
   */
  async commitCandidate(message: string): Promise<void> {
    if (this.conflictRepair) {
      await this.assertConflictResolved()
      const tree = (await this.run(['write-tree'])).stdout.trim()
      assertCommitSha(tree)
      const repair = this.conflictRepair
      const commit = (
        await this.run([
          'commit-tree',
          tree,
          '-p',
          repair.sourceSha,
          '-p',
          repair.targetSha,
          '-m',
          message,
        ])
      ).stdout.trim()
      assertCommitSha(commit)
      await this.run(['checkout', '--quiet', '--detach', commit])
      return
    }
    await this.run(['commit', '--quiet', '--message', message])
  }

  /**
   * The checked-out base, with nothing applied. `clean -fd` keeps ignored paths, so an
   * install the sandbox made (node_modules) survives for the next candidate.
   */
  async resetToBase(): Promise<void> {
    if (!this.baseSha) {
      throw new Error('Checkout the base commit before applying a patch.')
    }
    await this.run(['reset', '--hard', '--quiet', this.baseSha])
    await this.run(['clean', '-fd', '--quiet'])
  }

  /** Unstaged / working copy diff against HEAD. */
  async diff(): Promise<string> {
    const { stdout } = await this.run(['diff'])
    return stdout
  }

  /** Tracked files, so the model sees the project's shape without reading the disk. */
  async listFiles(): Promise<string[]> {
    const { stdout } = await this.run(['ls-files', '-z'])
    return stdout.split('\0').filter((name) => name !== '')
  }

  /**
   * Lines containing `text` literally. `-e` and `--` keep a pattern that starts with
   * a dash from being read as an option; `-I` skips binaries. No match is exit 1.
   */
  async search(text: string): Promise<string> {
    try {
      const { stdout } = await this.run([
        'grep',
        '-n',
        '-I',
        '--no-color',
        '--fixed-strings',
        '-e',
        text,
        '--',
      ])
      return stdout
    } catch (error) {
      if (error instanceof GitCommandError && error.code === 1) return ''
      throw error
    }
  }

  /**
   * Reads a file from the checkout for the prompt. `fromLog` is a path as a CI
   * log prints it, often absolute on the runner, so the longest suffix that
   * names a file here wins. Nothing outside the worktree or under `.git` is
   * readable, symlinks included. Null when no suffix matches.
   */
  async readFile(fromLog: string): Promise<{ path: string; text: string } | null> {
    const segments = fromLog
      .replace(/\\/g, '/')
      .split('/')
      .filter((segment) => segment !== '' && segment !== '.')
    if (segments.includes('..')) return null

    const root = await fs.realpath(this.options.dir)
    for (let start = 0; start < segments.length; start += 1) {
      const relative = segments.slice(start).join('/')
      if (relative === '.git' || relative.startsWith('.git/')) continue

      const resolved = await fs.realpath(path.join(root, relative)).catch(() => null)
      if (resolved === null) continue
      const inside = relativeInsideRoot(root, resolved)
      if (inside === null || inside.split(path.sep)[0] === '.git') continue

      const stats = await fs.stat(resolved)
      if (!stats.isFile()) continue

      const handle = await fs.open(resolved, 'r')
      try {
        const buffer = Buffer.alloc(Math.min(stats.size, MAX_READ_BYTES))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        return { path: relative, text: buffer.subarray(0, bytesRead).toString('utf8') }
      } finally {
        await handle.close()
      }
    }

    return null
  }

  /**
   * Always `HEAD:refs/heads/adamant/{run_id}`, never a ref the model chose.
   * Resolves to the commit pushed, which the merge is later pinned to.
   * Optionally accepts `expectedRemoteSha` to specify `--force-with-lease`.
   */
  async push(branch: string, expectedRemoteSha?: string | null): Promise<string> {
    if (branch !== this.agentBranch) {
      throw new GitDeniedError(
        `Unauthorized push to ${branch}. Allowed branch: ${this.agentBranch}`,
      )
    }
    // Read before the push, from the same HEAD the push sends.
    const head = await this.getHeadSha()
    const pushArgs = ['push', '--quiet']
    if (expectedRemoteSha) {
      pushArgs.push(`--force-with-lease=refs/heads/${this.agentBranch}:${expectedRemoteSha}`)
    }
    pushArgs.push('origin', `HEAD:refs/heads/${this.agentBranch}`)
    await this.run(pushArgs, {
      authenticated: true,
    })
    return head
  }

  async getHeadSha(): Promise<string> {
    const head = (await this.run(['rev-parse', '--verify', 'HEAD'])).stdout.trim()
    assertCommitSha(head)
    return head
  }

  async cleanup(): Promise<void> {
    if (this.askpassPath) {
      await fs.rm(path.dirname(this.askpassPath), { recursive: true, force: true })
      this.askpassPath = null
    }
    await fs.rm(this.options.dir, { recursive: true, force: true })
    // The mirror stays. Drop the registration for the worktree just removed.
    if (this.mirrorPath) {
      await this.run(['worktree', 'prune'], { cwd: this.mirrorPath }).catch(() => undefined)
    }
  }

  private async run(
    args: readonly string[],
    options?: {
      authenticated?: boolean
      input?: string
      allowedExitCodes?: readonly number[]
      cwd?: string
    },
  ): Promise<ExecResult> {
    assertAllowed(args)

    const env = gitProcessEnv(options?.cwd ?? this.options.dir)
    // In the checkout, git is told its repository; it does not look for one.
    if (options?.cwd === undefined) Object.assign(env, this.checkoutEnv())

    if (options?.authenticated) {
      env.GIT_ASKPASS = await this.ensureAskpass()
      env.ADAMANT_GIT_TOKEN = await this.options.token()
    }

    const result = await this.exec(args, {
      cwd: options?.cwd ?? this.options.dir,
      env,
      ...(options?.input === undefined ? {} : { input: options.input }),
      ...(this.runAs ? { runAs: this.runAs } : {}),
    })

    if (result.code !== 0 && !options?.allowedExitCodes?.includes(result.code)) {
      const secrets = env.ADAMANT_GIT_TOKEN ? [env.ADAMANT_GIT_TOKEN] : []
      const detail = redactText(result.stderr.trim() || result.stdout.trim(), secrets)
      throw new GitCommandError(`git ${args[0]} failed (${result.code}): ${detail}`, result.code)
    }

    return result
  }

  private ensureMirror(): Promise<string> {
    const root = this.options.mirrorRoot
    if (!root) throw new GitDeniedError('No mirror root was configured.')
    const mirror = mirrorDirectory(root, this.options.owner, this.options.name)
    this.mirrorPath = mirror
    return withMirrorLock(mirror, async () => {
      await fs.mkdir(root, { recursive: true })
      if (this.runAs) {
        // A mirror an earlier worker filled as root is handed over once. No container is ever
        // given a mirror, so nothing in it can move while this walks it.
        const made = await fs.lstat(mirror).catch(() => null)
        if (made === null) {
          await fs.mkdir(mirror)
          await this.own(mirror)
        } else if (made.uid !== this.runAs.uid) {
          await chownTree(mirror, this.runAs)
        }
      }
      try {
        await fs.access(path.join(mirror, 'HEAD'))
      } catch {
        await this.run(['init', '--bare', '--quiet', mirror], { cwd: root })
      }
      const listed = await this.run(['remote'], { cwd: mirror })
      if (!listed.stdout.split('\n').includes('origin')) {
        await this.run(['remote', 'add', 'origin', this.remoteUrl], { cwd: mirror })
      }
      return mirror
    })
  }

  /** Identity and the sandbox exclude, on a linked worktree whose `.git` is a file. */
  private async configureCheckout(): Promise<void> {
    await this.run(['config', 'user.name', 'adamant[bot]'])
    await this.run(['config', 'user.email', 'adamant[bot]@users.noreply.github.com'])
    await this.run(['config', 'commit.gpgsign', 'false'])
    const info = (await this.run(['rev-parse', '--git-path', 'info'])).stdout.trim()
    const dir = path.resolve(this.options.dir, info)
    await fs.mkdir(dir, { recursive: true })
    await this.own(dir)
    await fs.appendFile(path.join(dir, 'exclude'), `${SANDBOX_OWNED_PATHS.join('\n')}\n`)
    await this.own(path.join(dir, 'exclude'))
  }

  private async ensureAskpass(): Promise<string> {
    if (this.askpassPath) return this.askpassPath

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'adamant-askpass-'))
    const script = askpassScript()
    const file = path.join(dir, script.filename)
    await fs.writeFile(file, script.body, { mode: 0o700 })
    // git runs the helper, so the user git runs as has to be able to.
    await this.own(file)
    await this.own(dir)
    this.askpassPath = file

    return file
  }
}
