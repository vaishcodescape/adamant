import { execFile } from 'node:child_process'
import { realpath, mkdir } from 'node:fs/promises'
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

export async function createTaskWorkspace(
  repository: string,
  root: string,
  taskId: string,
  sha: string,
  signal: AbortSignal,
) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = path.join(root, taskId)
  // Retries reuse the same read-only snapshot. Validate ownership before reusing it.
  try {
    const existingRoot = await repositoryRoot(directory)
    const common = (
      await localGit(existingRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    ).trim()
    const expected = (
      await localGit(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    ).trim()
    if (common !== expected || (await repositoryHead(directory)) !== sha)
      throw new Error('Task workspace does not match repository snapshot')
    return directory
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'))
      throw error
  }
  await localGit(
    repository,
    ['worktree', 'add', '--no-checkout', '--detach', directory, sha],
    signal,
  )
  return directory
}
