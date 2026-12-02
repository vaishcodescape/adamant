import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { type SandboxOutcome, type SandboxProvider } from '../agent/deps.ts'
import { CACHE_MOUNT, DockerSandbox, sandboxOwner } from '../sandbox/index.ts'
import { type SandboxExecutionOptions, type SandboxResult } from '../sandbox/types.ts'
import { NO_FAILED_CHECKS, type FailedChecks, type FailedCommand } from './failed-steps.ts'
import { focusTestCommand, shellQuote } from './focus.ts'

/**
 * Proves a candidate in a sealed container. The candidate is already in the
 * workspace (`applyPatch` put it there), so this only runs commands and turns
 * the exit code into a verdict.
 *
 * Install may reach the network; tests never do. That split is the only reason
 * `network` is configurable at all — see docs/backend-architecture.md#sandbox.
 */
export interface SandboxRunnerOptions {
  readonly runId: string
  readonly workspacePath: string
  readonly workdir?: string
  /** Run once before the test command, with the network on. Skipped when empty. */
  readonly installCommand?: string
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
    Partial<Pick<DockerSandbox, 'removeRunContainers' | 'unavailable'>>
}

export interface DockerSandboxProvider extends SandboxProvider {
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
  /**
   * Whether dependencies install here at all: true once an install has succeeded, false once
   * one has failed on the unchanged code with none succeeding. Null until either is seen.
   */
  let installs: boolean | null = null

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

  /**
   * Installs unless the last install still stands. One install at a time: `prepare` may have
   * started it beside the agent's turn, and a validation arriving meanwhile waits for that one
   * instead of running a second over the same directory.
   */
  let installing: Promise<{ failed: SandboxOutcome | null; durationMs: number }> | null = null
  function ensureInstalled() {
    const run = (installing ?? Promise.resolve()).then(() => installNow())
    installing = run.catch(() => ({ failed: null, durationMs: 0 }))
    return run
  }
  async function installNow(): Promise<{ failed: SandboxOutcome | null; durationMs: number }> {
    if (!options.installCommand?.trim()) return { failed: null, durationMs: 0 }
    const print = await fingerprint(
      [options.workspacePath, installDir],
      [options.installCommand, options.image ?? ''],
    )
    if (await canReuseInstall(print)) return { failed: null, durationMs: 0 }

    const before = await entries(installDir)
    const install = await execute(options.installCommand, {
      network: 'bridge',
      timeoutMs: options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
      ...(await installCache()),
    })

    if (!install.success) {
      installed = null
      const verdict = verdictFor(install)
      return {
        failed: {
          // A failed install is never a pass; a pass-shaped result here is an
          // infrastructure problem, not a verdict on the candidate.
          verdict: verdict === 'pass' ? 'error' : verdict,
          commands,
          output: combine(install),
          ...(install.exitCode === null ? {} : { exitCode: install.exitCode }),
          durationMs: install.durationMs,
        },
        durationMs: install.durationMs,
      }
    }

    installs = true
    const after = await entries(installDir)
    installed = {
      fingerprint: print,
      outputs: [...after]
        .filter((name) => !before.has(name))
        .map((name) => path.join(installDir, name)),
    }
    return { failed: null, durationMs: install.durationMs }
  }

  /** On the unchanged code, which is where `reproduce` and `prepare` are called. */
  async function installBase() {
    const install = await ensureInstalled()
    if (install.failed && installs === null) installs = false
    return install
  }

  /**
   * With a candidate in the checkout. Where the unchanged code would not install either, the
   * failure is not the candidate's: reported as one, it cost a repair attempt and sent the
   * model after an error no diff could fix. The exception is a CI run that failed in its own
   * install step, where making the install work is the repair.
   */
  async function installCandidate() {
    const install = await ensureInstalled()
    if (!install.failed || installs !== false) return install
    if ((await loadChecks()).installFailed) return install
    return { ...install, failed: onBase(install.failed) }
  }

  function onBase(failed: SandboxOutcome): SandboxOutcome {
    return { ...failed, verdict: 'error', baseInstallFailed: true }
  }

  return {
    async runValidation(input) {
      const install = await installCandidate()
      if (install.failed) return install.failed
      return runTests(install.durationMs, input.focus ?? [])
    },

    async quickCheck(input) {
      const install = await installCandidate()
      if (install.failed) return install.failed
      const focus = input.focus ?? []
      // Nothing quick to run: the trial falls back to the full validation rather than
      // calling an install a pass.
      return (await fastChecks(install.durationMs, focus)) ?? runTests(install.durationMs, focus)
    },

    async prepare() {
      await installBase().catch(() => {})
    },

    async check(focus) {
      const focused = await focusedCommand(focus)
      const failed = await loadChecks()
      if (!focused && withoutTestCommand(failed.commands).length === 0) return null

      const install = await installCandidate()
      if (install.failed) return install.failed
      return fastChecks(install.durationMs, focus)
    },

    async reproduce(focus = []) {
      // A `pass` here ends the heal with no repair, so it is only returned when every failed
      // CI step was re-run as CI ran it. A focused filter that matched nothing, or a test that
      // fails only in suite order, passes on its own; anything short of the exact steps is
      // inconclusive (`null`), never a pass.
      const failed = await loadChecks()
      if (failed.blocked.length > 0 || failed.installFailed) return null
      const focused = await focusedCommand(focus)
      if (!focused && failed.commands.length === 0) return null

      const install = await installBase()
      // The install log says nothing about the failure the repair is for.
      if (install.failed) return onBase(install.failed)

      const quick = await fastChecks(install.durationMs, focus)
      if (quick && quick.verdict !== 'pass') return quick
      if (failed.commands.length === 0) return null

      const skippedTestStep = withoutTestCommand(failed.commands).length < failed.commands.length
      if (!skippedTestStep) return quick

      // The fast checks leave the test command out; CI ran it, so it runs here, whole.
      const spent = quick?.durationMs ?? install.durationMs
      const suite = await execute(options.testCommand, {
        network: 'none',
        timeoutMs: options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
      })
      return {
        verdict: verdictFor(suite),
        commands: [...(quick?.commands ?? commands.slice(0, -1)), options.testCommand],
        output: verdictFor(suite) === 'pass' ? '' : combine(suite),
        ...(suite.exitCode === null ? {} : { exitCode: suite.exitCode }),
        durationMs: spent + suite.durationMs,
      }
    },

    async failedChecks() {
      return loadChecks()
    },

    async unavailable() {
      return (await docker.unavailable?.(options.image ?? DEFAULT_SANDBOX_IMAGE)) ?? null
    },

    async dispose() {
      await docker.removeRunContainers?.(options.runId)
    },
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
    // The install writes here as the sandbox's user, which a root worker's directory refuses.
    const owner = sandboxOwner()
    if (owner) await fs.lchown(dir, owner.uid, owner.gid)
    await touchMarker(path.join(dir, LAST_USED_MARKER))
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
   * The focused failing tests, then the failed CI steps other than the test command, on what
   * is already installed: the cheap checks a trial or a CLI turn runs. `null` when there is
   * neither. Its `pass` is not the suite's: the test command never ran.
   */
  async function fastChecks(
    installMs: number,
    focus: readonly string[],
  ): Promise<SandboxOutcome | null> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS
    const focused = await focusedCommand(focus)
    const failed = await loadChecks()
    const checks = withoutTestCommand(failed.commands)
    if (!focused && checks.length === 0 && failed.blocked.length === 0) return null

    let spent = installMs
    const ranCommands = commands.slice(0, -1)
    const run = async (command: string, script: string, workdir?: string) => {
      const result = await execute(command, {
        network: 'none',
        timeoutMs,
        ...(workdir === undefined ? {} : { workdir }),
      })
      spent += result.durationMs
      ranCommands.push(script)
      if (verdictFor(result) === 'pass') return null
      return {
        verdict: verdictFor(result),
        commands: ranCommands,
        output: combine(result),
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        durationMs: spent,
      } satisfies SandboxOutcome
    }

    if (focused) {
      const failure = await run(focused, focused)
      if (failure) return failure
    }
    // A step that cannot be re-run stays unproven, however green the rest is.
    if (failed.blocked.length > 0) {
      return {
        verdict: 'error',
        commands: ranCommands,
        output: failed.blocked.join('\n'),
        durationMs: spent,
      }
    }
    for (const check of checks) {
      const failure = await run(check.command, check.script, check.workdir)
      if (failure) return failure
    }
    return { verdict: 'pass', commands: ranCommands, output: '', exitCode: 0, durationMs: spent }
  }

  /**
   * `installMs` is the install that ran just before, so the verdict's time
   * covers it. With `focus`, the failing tests run first: a failure there is
   * the verdict, and only a pass goes on to the whole suite, which alone can
   * say `pass`. The checks share one container and stop at the first failure.
   */
  async function runTests(installMs = 0, focus: readonly string[] = []): Promise<SandboxOutcome> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS
    let spent = installMs
    const install = commands.slice(0, -1)
    const focused = await focusedCommand(focus)
    const failed = await loadChecks()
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
    const steps: {
      command: string
      script: string
      workdir?: string
      kind: 'focus' | 'check' | 'suite'
    }[] = [
      ...(focused === null ? [] : [{ command: focused, script: focused, kind: 'focus' as const }]),
      ...checks.map((check) => ({
        command: check.command,
        script: check.script,
        ...(check.workdir && check.workdir !== '.' ? { workdir: check.workdir } : {}),
        kind: 'check' as const,
      })),
      { command: options.testCommand, script: options.testCommand, kind: 'suite' as const },
    ]
    // One network-off container for the focused tests, the failed steps and the suite.
    // The suite is still the only command that can say pass. Install stays separate.
    const onlySuite = steps.length === 1
    const script = onlySuite ? options.testCommand : checkScript(steps)
    const result = await execute(script, {
      network: 'none',
      timeoutMs: timeoutMs * steps.length,
    })
    spent += result.durationMs
    const raw = combine(result)
    const output = stripStepMarkers(raw)
    if (verdictFor(result) !== 'pass') {
      const index = onlySuite ? 0 : failedStepIndex(raw, steps.length)
      const ran = steps.slice(0, index + 1)
      return {
        verdict: verdictFor(result),
        commands: [...install, ...ran.map((step) => step.script)],
        output,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        durationMs: spent,
      }
    }
    return {
      verdict: 'pass',
      commands: [
        ...install,
        ...steps.filter((step) => step.kind !== 'focus').map((step) => step.script),
      ],
      output,
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      durationMs: spent,
    }
  }
}

/**
 * The cache is writable from inside the install container, so the name may be a link by now.
 * It is never followed: this runs as the worker, which may be root. A marker that cannot be
 * written costs nothing but an early eviction.
 */
async function touchMarker(file: string): Promise<void> {
  const { O_WRONLY, O_CREAT, O_TRUNC } = fsConstants
  // Absent on Windows, where a container cannot plant a link the worker would follow.
  const noFollow = fsConstants.O_NOFOLLOW ?? 0
  try {
    const handle = await fs.open(file, O_WRONLY | O_CREAT | O_TRUNC | noFollow, 0o644)
    try {
      await handle.writeFile(new Date().toISOString())
    } finally {
      await handle.close()
    }
  } catch {
    // Not a file the worker will write through.
  }
}

/**
 * One shell script: a marker, then each check, stopping at the first failure.
 * `cd` stays inside the step's subshell. A bare `cd dir && (command)` would leave
 * the shell in that directory, so the suite that follows would run there too.
 */
function checkScript(steps: readonly { command: string; workdir?: string | undefined }[]): string {
  const lines = ['set -e']
  for (const [index, step] of steps.entries()) {
    lines.push(`printf 'ADAMANT_STEP %s\\n' ${String(index)}`)
    const body = step.workdir ? `cd ${shellQuote(step.workdir)} && ${step.command}` : step.command
    lines.push(`(${body})`)
  }
  return lines.join('\n')
}

/** The step whose marker was printed last is the one that failed. */
function failedStepIndex(output: string, count: number): number {
  let index = 0
  for (const match of output.matchAll(/^ADAMANT_STEP (\d+)$/gm)) {
    const value = Number(match[1])
    if (value >= 0 && value < count) index = value
  }
  return index
}

function stripStepMarkers(text: string): string {
  return text.replace(/^ADAMANT_STEP \d+\n?/gm, '')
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
