import { execFile } from 'node:child_process'
import { realpath, mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { disabledFilterArgs } from '../agent/git-filters.ts'
import { redactText } from '../agent/recorder.ts'

const execute = promisify(execFile)
// No shell and no inherited provider keys in git's environment.
const gitEnv = () => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
})
export async function localGit(
  cwd: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  const env = gitEnv()
  const filters = await disabledFilterArgs(cwd, env, signal)
  const { stdout } = await execute(
    'git',
    [
      '-c',
      'core.hooksPath=',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'diff.external=',
      ...filters,
      ...args,
    ],
    {
      cwd,
      env,
      timeout: 30_000,
      // A diff past the review limit must reach the harness's own "too large" message.
      maxBuffer: 4 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    },
  )
  return stdout
}

export async function repositoryRoot(directory: string, signal?: AbortSignal): Promise<string> {
  const resolved = await realpath(directory)
  const root = (await localGit(resolved, ['rev-parse', '--show-toplevel'], signal)).trim()
  return realpath(root)
}

export async function repositoryHead(directory: string, signal?: AbortSignal): Promise<string> {
  const sha = (await localGit(directory, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)).trim()
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))
    throw new Error('Repository has no committed HEAD')
  return sha
}

/** Model reads use committed objects, never symlinks, untracked secrets, or the user's dirty tree. */
export class LocalWorkbench {
  private cwd: string
  private sha: string
  private signal: AbortSignal
  constructor(cwd: string, sha: string, signal: AbortSignal) {
    this.cwd = cwd
    this.sha = sha
    this.signal = signal
  }

  async listFiles() {
    return (await localGit(this.cwd, ['ls-tree', '-r', '-z', '--name-only', this.sha], this.signal))
      .split('\0')
      .filter(Boolean)
  }
  async readFile(file: string) {
    if (
      !file ||
      file.startsWith('-') ||
      path.isAbsolute(file) ||
      file.includes('\\') ||
      file.split('/').includes('..')
    )
      throw new Error('Repository-relative paths only')
    const tracked = await this.listFiles()
    if (!tracked.includes(file)) return null
    return {
      path: file,
      text: redactText(await localGit(this.cwd, ['show', `${this.sha}:${file}`], this.signal)),
    }
  }
  async search(text: string) {
    try {
      return redactText(
        await localGit(this.cwd, ['grep', '-n', '-F', '-e', text, this.sha, '--'], this.signal),
      )
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) return ''
      throw error
    }
  }
  async applyPatch(): Promise<never> {
    throw new Error('Local tasks propose diffs; applying changes requires validation')
  }
  async resetToBase(): Promise<void> {
    /* This workbench never edits repository files. */
  }
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError')
}

async function directoryExists(directory: string): Promise<boolean> {
  try {
    await stat(directory)
    return true
  } catch (error) {
    if (isEnoent(error)) return false
    throw error
  }
}

/** A worktree whose HEAD moved, or a half-created directory, cannot be reused. Remove it. */
async function discardTaskWorkspace(
  repository: string,
  root: string,
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted()
  let resolved = directory
  try {
    resolved = await realpath(directory)
  } catch (error) {
    if (isEnoent(error)) return
    if (isAbort(error, signal)) throw error
  }
  const relative = path.relative(root, resolved)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Task workspace escaped its root')
  }
  // `worktree remove` fails when the directory was never registered; prune drops a registration
  // whose directory is already gone. Either leftover makes the next add fail.
  await localGit(repository, ['worktree', 'remove', '--force', directory], signal).catch(
    (error: unknown) => {
      if (isAbort(error, signal)) throw error
    },
  )
  await rm(resolved, { recursive: true, force: true })
  await localGit(repository, ['worktree', 'prune'], signal).catch((error: unknown) => {
    if (isAbort(error, signal)) throw error
  })
}

async function reusableSnapshot(
  repository: string,
  directory: string,
  sha: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const existingRoot = await repositoryRoot(directory, signal)
    const common = (
      await localGit(
        existingRoot,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        signal,
      )
    ).trim()
    const expected = (
      await localGit(
        repository,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        signal,
      )
    ).trim()
    return common === expected && (await repositoryHead(directory, signal)) === sha
  } catch (error) {
    if (isAbort(error, signal)) throw error
    return false
  }
}

export async function createTaskWorkspace(
  repository: string,
  root: string,
  taskId: string,
  sha: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = path.resolve(root, taskId)
  const relative = path.relative(root, directory)
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.length === 0) {
    throw new Error('Task workspace escaped its root')
  }
  // Retries reuse the same snapshot only when it is still this commit of this repository.
  // A previous attempt that committed, or a worktree add that stopped halfway, used to throw
  // and the task never ran again.
  if (await reusableSnapshot(repository, directory, sha, signal)) return directory
  if (await directoryExists(directory))
    await discardTaskWorkspace(repository, root, directory, signal)
  signal.throwIfAborted()
  await localGit(
    repository,
    ['worktree', 'add', '--no-checkout', '--detach', directory, sha],
    signal,
  )
  return directory
}

async function resetTaskCheckout(
  workspace: string,
  sha: string,
  signal: AbortSignal,
): Promise<void> {
  await localGit(workspace, ['reset', '--quiet', '--hard', sha], signal)
  await localGit(workspace, ['clean', '-fdqx'], signal)
}

/**
 * The CLI harness needs a real checkout. One failed reset (a stale index lock, a half-written
 * tree) replaces the worktree and tries once more. The failure is this machine's git state, not
 * a reason to skip the provider.
 */
export async function checkoutTaskWorkspace(
  repository: string,
  root: string,
  taskId: string,
  sha: string,
  signal: AbortSignal,
): Promise<string> {
  const workspace = await createTaskWorkspace(repository, root, taskId, sha, signal)
  try {
    await resetTaskCheckout(workspace, sha, signal)
    return workspace
  } catch (error) {
    if (isAbort(error, signal)) throw error
    await discardTaskWorkspace(repository, root, workspace, signal)
    const fresh = await createTaskWorkspace(repository, root, taskId, sha, signal)
    await resetTaskCheckout(fresh, sha, signal)
    return fresh
  }
}
