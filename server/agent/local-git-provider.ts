import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { relativeInsideRoot } from '../shared/worktree-path.ts'
import { type GitProvider, type PullRequestRef } from './deps.ts'
import { runGit, secureGitEnv } from './local-workspace.ts'
import {
  validateBoundedPatch,
  DEFAULT_BOUNDED_PATCH_LIMITS,
  type BoundedPatchLimits,
} from '../security/bounded-patch-policy.ts'
import { GitDeniedError } from '../worker/git.ts'

const MAX_READ_BYTES = 100 * 1024
/** The identity the worker commits heals under (server/worker/git.ts). */
const COMMIT_AUTHOR = { name: 'adamant[bot]', email: 'adamant[bot]@users.noreply.github.com' }

/**
 * A resolved file is inside the worktree. `startsWith(root + sep)` misses Windows paths that
 * differ by drive-letter case or slash direction after `realpath`.
 */
export function isResolvedInside(
  root: string,
  resolved: string,
  paths: typeof path = path,
): boolean {
  return relativeInsideRoot(root, resolved, paths.sep === '\\' ? 'win32' : 'posix') !== null
}

export interface LocalGitProviderOptions {
  readonly worktreePath: string
  readonly baseSha: string
  readonly defaultBranch?: string | undefined
  readonly failureLogs?: string | (() => Promise<string>) | undefined
  readonly repoPath?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly kind?: 'ci' | 'cd' | 'security' | 'conflict' | undefined
  readonly limits?: BoundedPatchLimits | undefined
}

export interface LocalPublishedPr {
  readonly branch: string
  readonly base: string
  readonly title: string
  readonly body: string
}

export class LocalGitProvider implements GitProvider {
  readonly worktreePath: string
  readonly baseSha: string
  readonly defaultBranch: string
  readonly kind?: string | undefined
  readonly limits?: BoundedPatchLimits | undefined
  private readonly failureLogs: string | (() => Promise<string>)
  private readonly repoPath: string | undefined
  private readonly signal: AbortSignal | undefined
  private publishedPr: LocalPublishedPr | null = null

  constructor(options: LocalGitProviderOptions) {
    this.worktreePath = path.resolve(options.worktreePath)
    this.baseSha = options.baseSha
    this.defaultBranch = options.defaultBranch ?? 'main'
    this.failureLogs = options.failureLogs ?? ''
    this.repoPath = options.repoPath ? path.resolve(options.repoPath) : undefined
    this.signal = options.signal
    this.kind = options.kind
    this.limits = options.limits
  }

  get published(): LocalPublishedPr | null {
    return this.publishedPr
  }

  async fetch(): Promise<void> {
    // Local worktree already has all objects from the local repository.
  }

  async checkout(sha: string): Promise<void> {
    await runGit(this.worktreePath, ['checkout', '--detach', sha], { signal: this.signal })
    await runGit(this.worktreePath, ['clean', '-fd'], { signal: this.signal })
  }

  async resetToBase(): Promise<void> {
    await runGit(this.worktreePath, ['reset', '--hard', this.baseSha], { signal: this.signal })
    await runGit(this.worktreePath, ['clean', '-fd'], { signal: this.signal })
  }

  async applyPatch(
    patch: string,
    options?: { kind?: string; limits?: BoundedPatchLimits },
  ): Promise<void> {
    const isSecurity = (options?.kind ?? this.kind) === 'security'
    if (isSecurity) {
      const effectiveLimits = options?.limits ?? this.limits ?? DEFAULT_BOUNDED_PATCH_LIMITS
      const bounded = validateBoundedPatch(patch, effectiveLimits)
      if (!bounded.valid) {
        const reasons = bounded.errors.map((e) => `[${e.code}] ${e.message}`)
        throw new GitDeniedError(`LocalGitProvider defense-in-depth refusal: ${reasons.join('; ')}`)
      }
    }
    await this.resetToBase()
    const input = patch.endsWith('\n') ? patch : `${patch}\n`
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'git',
        [
          '-c',
          'core.hooksPath=',
          '-c',
          'core.fsmonitor=false',
          'apply',
          '--recount',
          '--whitespace=nowarn',
          '-',
        ],
        {
          cwd: this.worktreePath,
          env: secureGitEnv(),
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )

      let stderr = ''
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString()
      })

      const onAbort = () => {
        child.kill()
      }
      this.signal?.addEventListener('abort', onAbort)
      child.on('error', reject)
      child.on('close', (code) => {
        this.signal?.removeEventListener('abort', onAbort)
        if (this.signal?.aborted) {
          const aborted = new Error('Run was aborted')
          aborted.name = 'AbortError'
          reject(aborted)
          return
        }
        if (code === 0) {
          resolve()
        } else {
          reject(new Error(`git apply failed (exit ${code}): ${stderr.trim()}`))
        }
      })

      if (this.signal?.aborted) onAbort()
      child.stdin.end(input)
    })
  }

  async commit(message: string): Promise<void> {
    // Stage all changes made by the patch / CLI
    await runGit(this.worktreePath, ['add', '-A'], { signal: this.signal })
    // runGit hides the global config, and the person's name and email with it, so without
    // an identity here every local heal stopped at "Author identity unknown". Named as the
    // worker names its commits; this commit stays local and is never pushed.
    await runGit(
      this.worktreePath,
      [
        '-c',
        `user.name=${COMMIT_AUTHOR.name}`,
        '-c',
        `user.email=${COMMIT_AUTHOR.email}`,
        'commit',
        '-m',
        message,
      ],
      { signal: this.signal },
    )
  }

  async push(_branch: string): Promise<string> {
    // In local execution we do not push to remote origin.
    // Return the commit SHA of the locally committed candidate.
    const headSha = await runGit(this.worktreePath, ['rev-parse', 'HEAD'], { signal: this.signal })
    return headSha
  }

  async openPr(branch: string, base: string, title: string, body: string): Promise<PullRequestRef> {
    this.publishedPr = { branch, base, title, body }
    return {
      number: 0,
      url: `local://${branch}`,
    }
  }

  async mergePr(_prNumber: number, _headSha: string): Promise<void> {
    // Local runs never auto-merge directly; merging is governed by the VPS HITL gate.
  }

  async conflictStillActive(): Promise<boolean> {
    // Local runs never repair a remote pull request, so there is no GitHub
    // merge state to re-check. Fail closed rather than silently returning true.
    throw new Error('conflictStillActive is not supported for local runs')
  }

  async baseBranchHead(): Promise<string | null> {
    if (!this.repoPath) return null
    try {
      return await runGit(this.repoPath, ['rev-parse', this.defaultBranch], { signal: this.signal })
    } catch {
      return null
    }
  }

  async getFailureLogs(): Promise<string> {
    if (typeof this.failureLogs === 'function') {
      return this.failureLogs()
    }
    return this.failureLogs
  }

  async readFile(fromLog: string): Promise<{ path: string; text: string } | null> {
    const segments = fromLog
      .replace(/\\/g, '/')
      .split('/')
      .filter((s) => s !== '' && s !== '.')
    if (segments.includes('..')) return null

    const root = await fs.realpath(this.worktreePath)
    for (let start = 0; start < segments.length; start += 1) {
      const relPath = segments.slice(start).join('/')
      if (relPath === '.git' || relPath.startsWith('.git/')) continue

      const resolved = await fs.realpath(path.join(root, relPath)).catch(() => null)
      if (!resolved || !isResolvedInside(root, resolved)) continue

      const stats = await fs.stat(resolved).catch(() => null)
      if (!stats || !stats.isFile()) continue

      const handle = await fs.open(resolved, 'r')
      try {
        const buffer = Buffer.alloc(Math.min(stats.size, MAX_READ_BYTES))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        return { path: relPath, text: buffer.subarray(0, bytesRead).toString('utf8') }
      } finally {
        await handle.close()
      }
    }
    return null
  }

  async listFiles(): Promise<string[]> {
    const out = await runGit(this.worktreePath, ['ls-files', '-z'], { signal: this.signal })
    return out.split('\0').filter(Boolean)
  }

  async search(text: string): Promise<string> {
    try {
      return await runGit(this.worktreePath, ['grep', '-n', '-F', '-e', text, 'HEAD', '--'], {
        signal: this.signal,
      })
    } catch (error) {
      if (this.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error
      }
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
        return ''
      }
      return ''
    }
  }
}
