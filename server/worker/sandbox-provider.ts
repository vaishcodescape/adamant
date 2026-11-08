import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { type SandboxOutcome, type SandboxProvider } from '../agent/deps.ts'
import { CACHE_MOUNT, DockerSandbox } from '../sandbox/index.ts'
import {
  REGISTRY_NETWORK,
  type SandboxExecutionOptions,
  type SandboxResult,
} from '../sandbox/types.ts'
import { NO_FAILED_CHECKS, type FailedChecks, type FailedCommand } from './failed-steps.ts'
import { focusTestCommand } from './focus.ts'

/**
 * Proves a candidate in a sealed container. The candidate is already in the
 * workspace (`applyPatch` put it there), so this only runs commands and turns
 * the exit code into a verdict.
 *
 * Install may reach package registries and nothing else; tests have no network.
 * That split is the only reason `network` is configurable at all — see
 * docs/backend-architecture.md#sandbox.
 */
export interface SandboxRunnerOptions {
  readonly runId: string
  readonly workspacePath: string
  readonly workdir?: string
  /** Run once before the test command, reaching only package registries. Skipped when empty. */
  readonly installCommand?: string
  /** Used instead of `installCommand` for a candidate, when the two differ. */
  readonly candidateInstallCommand?: string
  readonly testCommand: string
  readonly image?: string
  /** The image's own user when it has one; `node` otherwise, as DockerSandbox defaults. */
  readonly user?: string
  /** Set on every container, install and tests alike. */
  readonly env?: Readonly<Record<string, string>>
  /**
   * This repository's package cache on the host, mounted into the install
   * container only. Created on first use. Absent: every install is cold.
   */
  readonly cacheDir?: string
  /** The CI steps that failed. Each must pass too, or a test run proves nothing about them. */
  readonly failedChecks?: () => Promise<FailedChecks>
  readonly timeoutMs?: number
  readonly installTimeoutMs?: number
  readonly sandbox?: Pick<DockerSandbox, 'run'> &
    Partial<Pick<DockerSandbox, 'removeRunContainers'>>
}

export interface DockerSandboxProvider extends SandboxProvider {
  reproduce: NonNullable<SandboxProvider['reproduce']>
  /** Removes any container still running for this run. Call it when the run ends. */
  dispose(): Promise<void>
}

const MAX_OUTPUT_CHARS = 16_000
const DEFAULT_INSTALL_TIMEOUT_MS = 300_000
const DEFAULT_TEST_TIMEOUT_MS = 600_000
/** What `readSandboxSettings` falls back to; the warm-up runs before any run reads settings. */
export const DEFAULT_SANDBOX_IMAGE = 'node:22-bookworm-slim'
/** Written into a repository's cache at each install, so eviction knows what is idle. */
const LAST_USED_MARKER = '.last-used'

/** Files whose contents decide what an install produces. */
const DEPENDENCY_MANIFESTS = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'bun.lockb',
  'requirements.txt',
  'pyproject.toml',
  'poetry.lock',
  'Pipfile.lock',
  'go.sum',
  'Cargo.lock',
  'Gemfile.lock',
]

/** npm, pnpm and Yarn classic read the first; modern Yarn reads the second and rejects others. */
const NO_LIFECYCLE_SCRIPTS = {
  npm_config_ignore_scripts: 'true',
  YARN_ENABLE_SCRIPTS: 'false',
}

/** What a previous successful install in this run left behind. */
interface InstallRecord {
  readonly fingerprint: string
  /** Top-level entries the install created, e.g. node_modules. */
  readonly outputs: readonly string[]
}

function workdirPath(workspacePath: string, workdir: string | undefined): string {
  if (!workdir?.trim()) return workspacePath
  const resolved = path.resolve(workspacePath, workdir.trim().replace(/^[/\\]+/, ''))
  return resolved.startsWith(`${workspacePath}${path.sep}`) ? resolved : workspacePath
}

async function fingerprint(dirs: readonly string[], extra: readonly string[]): Promise<string> {
  const hash = createHash('sha256')
  for (const part of extra) hash.update(`${part}\0`)
  for (const dir of new Set(dirs)) {
    for (const name of DEPENDENCY_MANIFESTS) {
      const content = await fs.readFile(path.join(dir, name)).catch(() => null)
      hash.update(`${dir}/${name}\0`)
      hash.update(content ?? '\0missing\0')
    }
  }
  return hash.digest('hex')
}

async function entries(dir: string): Promise<Set<string>> {
  return new Set(await fs.readdir(dir).catch(() => []))
}

async function allExist(paths: readonly string[]): Promise<boolean> {
  const checks = await Promise.all(
    paths.map((target) =>
      fs.access(target).then(
        () => true,
        () => false,
      ),
    ),
  )
  return checks.every(Boolean)
}

function tail(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? text.slice(-MAX_OUTPUT_CHARS) : text
}

function combine(result: SandboxResult): string {
  return tail([result.stdout, result.stderr].filter((part) => part.trim().length > 0).join('\n'))
}

/** Infra problems are not a verdict on the patch; they are reported as `error`. */
function verdictFor(result: SandboxResult): SandboxOutcome['verdict'] {
  if (result.reason === 'TIMEOUT') return 'timeout'
  if (result.reason === 'INFRA_FAILURE' || result.reason === 'INVALID_WORKSPACE') return 'error'
  return result.success ? 'pass' : 'fail'
}

/**
 * Why this result says nothing about the project, if it doesn't. 126 and 127
 * are the shell failing to start a command: the sandbox lacks a tool CI has,
 * which would otherwise look exactly like reproducing the failure.
 */
function unseenStatus(result: SandboxResult): 'timeout' | 'error' | 'missing_command' | null {
  const verdict = verdictFor(result)
  if (verdict === 'timeout' || verdict === 'error') return verdict
  return result.exitCode === 126 || result.exitCode === 127 ? 'missing_command' : null
}

export function createDockerSandboxProvider(options: SandboxRunnerOptions): DockerSandboxProvider {
  const docker = options.sandbox ?? new DockerSandbox()
  const commands = [options.installCommand, options.testCommand].filter(
    (command): command is string => Boolean(command && command.trim()),
  )

  // A retry of this run may find the previous worker's container still
  // running in the worktree: the daemon outlived the worker that started it.
  // It is removed once, before this run's first container.
  let cleared: Promise<void> | null = null
  const clearLeftovers = () =>
    (cleared ??= docker.removeRunContainers?.(options.runId) ?? Promise.resolve())

  const execute = async (command: string, extra: Partial<SandboxExecutionOptions>) => {
    await clearLeftovers()
    return docker.run({
      runId: options.runId,
      workspacePath: options.workspacePath,
      ...(options.workdir ? { workdir: options.workdir } : {}),
      command,
      ...(options.image === undefined ? {} : { image: options.image }),
      ...(options.user === undefined ? {} : { user: options.user }),
      ...extra,
      ...(options.env || extra.env ? { env: { ...extra.env, ...options.env } } : {}),
    })
  }

  const installDir = workdirPath(options.workspacePath, options.workdir)
  let installed: InstallRecord | null = null

  let failedChecks: Promise<FailedChecks> | null = null
  const loadChecks = () =>
    (failedChecks ??= options.failedChecks?.() ?? Promise.resolve(NO_FAILED_CHECKS))

  /** The failed steps left to run. The test command is run anyway, so it is not repeated. */
  function withoutTestCommand(checks: readonly FailedCommand[]): readonly FailedCommand[] {
    const folder = path.posix.normalize(options.workdir ?? '.')
    return checks.filter(
      (check) =>
        check.script !== options.testCommand.trim() ||
        path.posix.normalize(check.workdir) !== folder,
    )
  }

  /**
   * A retry re-ran the full install (often a minute) for a candidate that did
   * not touch a dependency. It is reused only when every manifest is
   * byte-identical and what the last install created is still on disk:
   * `git clean` removes it between candidates unless the repo ignores it.
   */
  async function canReuseInstall(print: string): Promise<boolean> {
    if (!installed || installed.fingerprint !== print || installed.outputs.length === 0) {
      return false
    }
    return allExist(installed.outputs)
  }

  return {
    async runValidation(input) {
      const { durationMs, failure } = await installDependencies({ candidate: true })
      if (failure) {
        const verdict = verdictFor(failure)
        return {
          // A failed install is never a pass; a pass-shaped result here is an
          // infrastructure problem, not a verdict on the candidate.
          verdict: verdict === 'pass' ? 'error' : verdict,
          commands,
          output: combine(failure),
          ...(failure.exitCode === null ? {} : { exitCode: failure.exitCode }),
          durationMs,
        }
      }
      return runTests(durationMs, input.focus ?? [])
    },

    async reproduce(input) {
      const checks = await loadChecks()
      if (checks.blocked.length > 0) {
        return { status: 'blocked', commands: [], output: checks.blocked.join('\n'), durationMs: 0 }
      }

      const install = commands.slice(0, -1)
      const { durationMs: installMs, failure } = await installDependencies({ candidate: false })
      if (failure) {
        const status =
          unseenStatus(failure) ?? (checks.installFailed ? 'reproduced' : 'install_failed')
        return { status, commands: install, output: combine(failure), durationMs: installMs }
      }

      const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS
      const focused = await focusedCommand(input.focus ?? [])
      // Without a failed step to go on (no Actions run names one), the tests are the evidence.
      const steps: readonly { script: string; command: string; workdir?: string }[] =
        checks.commands.length > 0
          ? checks.commands
          : [focused, options.testCommand]
              .filter((command): command is string => command !== null)
              .map((command) => ({ script: command, command }))

      let spent = installMs
      const ran: string[] = [...install]
      let last = ''
      for (const step of steps) {
        const result = await execute(step.command, {
          network: 'none',
          timeoutMs,
          ...(step.workdir === undefined ? {} : { workdir: step.workdir }),
        })
        spent += result.durationMs
        ran.push(step.script)
        last = combine(result)
        const unseen = unseenStatus(result)
        if (unseen) return { status: unseen, commands: ran, output: last, durationMs: spent }
        if (!result.success) {
          return { status: 'reproduced', commands: ran, output: last, durationMs: spent }
        }
      }
      return { status: 'passed', commands: ran, output: last, durationMs: spent }
    },

    async dispose() {
      await docker.removeRunContainers?.(options.runId)
    },
  }

  /**
   * Installs unless the last install still holds. `failure` is the install that
   * did not succeed; `durationMs` is the time it spent either way. A candidate's
   * install never runs lifecycle scripts: a patch could add a dependency with a
   * postinstall, or edit a file an existing script runs. The project's own code
   * installed earlier, on the unpatched commit, is what those scripts are for.
   */
  async function installDependencies({ candidate }: { candidate: boolean }): Promise<{
    durationMs: number
    failure: SandboxResult | null
  }> {
    if (!options.installCommand?.trim()) return { durationMs: 0, failure: null }

    const print = await fingerprint(
      [options.workspacePath, installDir],
      [options.installCommand, options.image ?? ''],
    )
    if (await canReuseInstall(print)) return { durationMs: 0, failure: null }

    const before = await entries(installDir)
    const cache = await installCache()
    const command = candidate
      ? (options.candidateInstallCommand ?? options.installCommand)
      : options.installCommand
    const install = await execute(command, {
      network: REGISTRY_NETWORK,
      timeoutMs: options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
      ...cache,
      env: { ...cache.env, ...(candidate ? NO_LIFECYCLE_SCRIPTS : {}) },
    })
    if (!install.success) {
      installed = null
      return { durationMs: install.durationMs, failure: install }
    }

    const after = await entries(installDir)
    installed = {
      fingerprint: print,
      outputs: [...after]
        .filter((name) => !before.has(name))
        .map((name) => path.join(installDir, name)),
    }
    return { durationMs: install.durationMs, failure: null }
  }

  /**
   * The repository's package cache for the install container, with each
   * manager pointed at its own directory under the mount. Without one, pip is
   * told not to cache: the Python image's user has no home to cache in.
   */
  async function installCache(): Promise<Pick<SandboxExecutionOptions, 'cacheDir' | 'env'>> {
    const dir = options.cacheDir
    if (!dir) return { env: { PIP_NO_CACHE_DIR: '1' } }
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, LAST_USED_MARKER), new Date().toISOString())
    return {
      cacheDir: dir,
      env: {
        npm_config_cache: `${CACHE_MOUNT}/npm`,
        npm_config_store_dir: `${CACHE_MOUNT}/pnpm`,
        YARN_CACHE_FOLDER: `${CACHE_MOUNT}/yarn`,
        PIP_CACHE_DIR: `${CACHE_MOUNT}/pip`,
      },
    }
  }

  /** A command for just the failing tests, when the runner and the names allow one. */
  function focusedCommand(focus: readonly string[]): Promise<string | null> {
    if (focus.length === 0) return Promise.resolve(null)
    return focusTestCommand(options.testCommand, focus, {
      scripts: async () => {
        try {
          const text = await fs.readFile(path.join(installDir, 'package.json'), 'utf8')
          return (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? null
        } catch {
          return null
        }
      },
      exists: (relative) =>
        fs.access(path.join(installDir, relative)).then(
          () => true,
          () => false,
        ),
    })
  }

  /**
   * `installMs` is the install that ran just before, so the verdict's time
   * covers it. With `focus`, the failing tests run first: a failure there is
   * the verdict, and only a pass goes on to the whole suite, which alone can
   * say `pass`.
   */
  async function runTests(installMs = 0, focus: readonly string[] = []): Promise<SandboxOutcome> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS
    let spent = installMs

    const focused = await focusedCommand(focus)
    if (focused) {
      const quick = await execute(focused, { network: 'none', timeoutMs })
      spent += quick.durationMs
      if (verdictFor(quick) !== 'pass') {
        return {
          verdict: verdictFor(quick),
          commands: [...commands.slice(0, -1), focused],
          output: combine(quick),
          ...(quick.exitCode === null ? {} : { exitCode: quick.exitCode }),
          durationMs: spent,
        }
      }
    }

    const failed = await loadChecks()
    const install = commands.slice(0, -1)
    // A step that cannot be re-run stays unproven, however green the tests are.
    if (failed.blocked.length > 0) {
      return {
        verdict: 'error',
        commands: install,
        output: failed.blocked.join('\n'),
        durationMs: spent,
      }
    }

    const checks = withoutTestCommand(failed.commands)
    const verified = [...install, ...checks.map((check) => check.script), options.testCommand]
    for (const [index, check] of checks.entries()) {
      const result = await execute(check.command, {
        network: 'none',
        timeoutMs,
        workdir: check.workdir,
      })
      spent += result.durationMs
      if (verdictFor(result) !== 'pass') {
        return {
          verdict: verdictFor(result),
          commands: [...install, ...checks.slice(0, index + 1).map((ran) => ran.script)],
          output: combine(result),
          ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
          durationMs: spent,
        }
      }
    }

    const tests = await execute(options.testCommand, { network: 'none', timeoutMs })
    return {
      verdict: verdictFor(tests),
      commands: verified,
      output: combine(tests),
      ...(tests.exitCode === null ? {} : { exitCode: tests.exitCode }),
      durationMs: spent + tests.durationMs,
    }
  }
}

/**
 * Removes repository caches under `cacheRoot` that no install has touched for
 * `maxAgeMs`. Run at worker boot, off the run path; a repository that comes
 * back simply starts cold again. Returns the names it removed.
 */
export async function evictStaleCaches(
  cacheRoot: string,
  maxAgeMs: number,
  now = Date.now(),
): Promise<string[]> {
  const names = await fs.readdir(cacheRoot).catch(() => [] as string[])
  const removed: string[] = []
  for (const name of names) {
    const dir = path.join(cacheRoot, name)
    const entry = await fs.stat(dir).catch(() => null)
    if (!entry?.isDirectory()) continue
    const marker = await fs.stat(path.join(dir, LAST_USED_MARKER)).catch(() => null)
    if (now - (marker?.mtimeMs ?? entry.mtimeMs) < maxAgeMs) continue
    await fs.rm(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

/**
 * Pulls the sandbox image at boot, off the run path. On a cold host the first
 * `docker run` otherwise spends its first minute on the registry, inside a
 * heal's install timeout. A failed pull is logged and nothing more: the next
 * `docker run` pulls on its own, as it always did.
 */
export async function warmSandboxImage(
  image = process.env.ADAMANT_SANDBOX_IMAGE ?? DEFAULT_SANDBOX_IMAGE,
  docker: Pick<DockerSandbox, 'pullImage'> = new DockerSandbox(),
  log: Pick<Console, 'log' | 'error'> = console,
): Promise<boolean> {
  const pulled = await docker.pullImage(image)
  if (pulled) log.log(`@adamant/worker sandbox image ready: ${image}`)
  else log.error(`@adamant/worker could not pull ${image}; the first sandbox run will try again`)
  return pulled
}
