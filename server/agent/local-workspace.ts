import { execFile } from 'node:child_process'
import { mkdir, realpath, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { disabledFilterArgs } from './git-filters.ts'

const execute = promisify(execFile)

const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/

/** Secure Git environment: no interactive prompts, no global/system hooks or configs. */
export function secureGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? os.homedir(),
    USERPROFILE: process.env.USERPROFILE ?? os.homedir(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  }
}

/** Standard isolated Git command execution with timeout and security flags. */
export async function runGit(
  cwd: string,
  args: readonly string[],
  options?: {
    signal?: AbortSignal | undefined
    timeoutMs?: number | undefined
    input?: string | undefined
  },
): Promise<string> {
  const env = secureGitEnv()
  const filters = await disabledFilterArgs(cwd, env, options?.signal)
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
      timeout: options?.timeoutMs ?? 60_000,
      maxBuffer: 4 * 1024 * 1024,
      ...(options?.signal ? { signal: options.signal } : {}),
    },
  )
  return stdout.trim()
}

/** Verifies that childPath is strictly located inside parentPath (preventing directory traversal). */
export function isStrictlyInside(childPath: string, parentPath: string): boolean {
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath))
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export interface CreateWorktreeOptions {
  readonly repoPath: string
  readonly runId: string
  readonly sourceSha: string
  readonly workspaceRoot?: string | undefined
  readonly signal?: AbortSignal | undefined
}

export class LocalGitWorkspaceManager {
  private readonly defaultWorkspaceRoot: string

  constructor(workspaceRoot?: string) {
    this.defaultWorkspaceRoot =
      workspaceRoot ??
      process.env.ADAMANT_WORKTREE_ROOT ??
      path.join(os.homedir(), '.adamant', 'worktrees')
  }

  /** Validates repository path, resolves realpath and confirms it is a git worktree or repo. */
  async validateRepository(repoPath: string, signal?: AbortSignal | undefined): Promise<string> {
    if (!repoPath || typeof repoPath !== 'string') {
      throw new Error('Repository path is required')
    }
    const resolved = await realpath(repoPath).catch(() => {
      throw new Error(`Repository path does not exist: ${repoPath}`)
    })
    const toplevel = await runGit(resolved, ['rev-parse', '--show-toplevel'], { signal }).catch(
      () => {
        throw new Error(`Directory is not a git repository: ${resolved}`)
      },
    )
    return realpath(toplevel)
  }

  /**
   * Creates an isolated detached worktree at the given commit SHA.
   * Never modifies the active checkout or working tree of the user's repository.
   */
  async createWorktree(options: CreateWorktreeOptions): Promise<string> {
    const { runId, sourceSha, signal } = options
    if (!RUN_ID_PATTERN.test(runId)) {
      throw new Error(`Invalid run ID for worktree creation: ${runId}`)
    }
    if (!SHA_PATTERN.test(sourceSha)) {
      throw new Error(`Invalid source SHA for worktree creation: ${sourceSha}`)
    }

    const repoPath = await this.validateRepository(options.repoPath, signal)
    const baseDir = path.resolve(options.workspaceRoot ?? this.defaultWorkspaceRoot)
    await mkdir(baseDir, { recursive: true, mode: 0o700 })

    const worktreePath = path.join(baseDir, runId)
    if (!isStrictlyInside(worktreePath, baseDir)) {
      throw new Error(`Worktree path traversal detected: ${worktreePath}`)
    }

    // If a worktree already exists at this path from an interrupted run, clean it up first.
    try {
      const existingStat = await stat(worktreePath)
      if (existingStat.isDirectory()) {
        await this.removeWorktree(repoPath, worktreePath).catch(() => {})
      }
    } catch {
      // Path does not exist; ready to create.
    }

    // A full checkout would run smudge filters. Populate the tree afterwards with those drivers off.
    try {
      await runGit(
        repoPath,
        ['worktree', 'add', '--no-checkout', '--detach', worktreePath, sourceSha],
        { signal },
      )
    } catch (error) {
      if (signal?.aborted) throw error
      await runGit(repoPath, ['worktree', 'prune']).catch(() => {})
      await runGit(
        repoPath,
        ['worktree', 'add', '--no-checkout', '--detach', worktreePath, sourceSha],
        { signal },
      )
    }
    await runGit(worktreePath, ['reset', '--quiet', '--hard', sourceSha], { signal })

    return worktreePath
  }

  /** Safely removes the worktree and cleans up remaining directories. */
  async removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
    try {
      await runGit(repoPath, ['worktree', 'remove', '--force', worktreePath])
    } catch {
      // If git worktree remove failed (e.g. untracked files or deleted gitdir), prune and delete
      await runGit(repoPath, ['worktree', 'prune']).catch(() => {})
    }
    await rm(worktreePath, { recursive: true, force: true }).catch(() => {})
    await runGit(repoPath, ['worktree', 'prune']).catch(() => {})
  }

  /** Prunes all stale worktree references from git. */
  async pruneWorktrees(repoPath: string): Promise<void> {
    await runGit(repoPath, ['worktree', 'prune']).catch(() => {})
  }
}
