import { spawn, type ChildProcess } from 'node:child_process'
import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { redactText } from '../shared/redact.ts'
import type { SandboxExecutionOptions, SandboxResult, SpawnFunction } from './types.ts'

const MAX_BUFFER_BYTES = 512 * 1024 // 512KB bounded tail
/** Set on every container so leftovers can be found by run, whoever started them. */
const RUN_LABEL = 'adamant.run'
/** Where a repository's package cache appears inside an install container. */
export const CACHE_MOUNT = '/adamant-cache'

export const CONTAINER_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/

const ALLOWED_SANDBOX_NETWORKS = new Set(['none', 'bridge'])
const SAFE_CONTAINER_USER = /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/
const SAFE_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

function isUnsafeRootUser(userSpec: string): boolean {
  const [uidOrName] = userSpec.split(':')
  const lower = (uidOrName ?? '').toLowerCase()
  return lower === '0' || lower === 'root'
}

export const ALLOWED_CONTAINER_MOUNT_DESTINATIONS = new Set([
  '/workspace',
  '/workspace/.git',
  '/adamant-cache',
  '/adamant-canary',
  '/supervisor/repro-supervisor.mjs',
])

const CLI_TIMEOUT_MS = 30_000
/** A cold pull is tens of megabytes; a slow or private registry takes longer. */
const PULL_TIMEOUT_MS = 10 * 60_000
/** `docker desktop start` blocks until the engine is up, or this long. */
const DESKTOP_START_TIMEOUT_MS = 90_000
/** How long to wait after a launch before giving a heal up. Docker Desktop is often 20–40s. */
const DAEMON_WAIT_MS = 90_000
const DAEMON_POLL_MS = 500

/** What a person launches when `docker desktop start` is not there. Empty where we have no launcher. */
function dockerLaunches(): { command: string; args: string[] }[] {
  switch (process.platform) {
    case 'darwin':
      return [{ command: 'open', args: ['-a', 'Docker'] }]
    case 'linux':
      // Docker Desktop first, then the engine. Neither is asked for a password.
      return [
        { command: 'systemctl', args: ['--user', 'start', 'docker-desktop'] },
        { command: 'systemctl', args: ['start', 'docker'] },
      ]
    default:
      return []
  }
}

/**
 * Where Docker Desktop keeps its credential helpers. A worker started from the app, not a login
 * shell, does not have these on PATH, and `docker pull` then fails on `docker-credential-desktop`
 * however long the heal waits.
 */
function dockerHelperDirs(): string[] {
  const dirs = [path.join(os.homedir(), '.docker', 'bin')]
  if (process.platform === 'darwin') {
    dirs.push('/Applications/Docker.app/Contents/Resources/bin')
  }
  return dirs.filter(isDirectory)
}

/** The worker's environment with Docker's helpers reachable. The worker's own PATH comes first. */
function dockerEnv(): NodeJS.ProcessEnv {
  const current = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir.length > 0)
  const extra = dockerHelperDirs().filter((dir) => !current.includes(dir))
  if (extra.length === 0) return process.env
  return { ...process.env, PATH: [...current, ...extra].join(path.delimiter) }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
const FORBIDDEN_SECRET_KEYS = [
  'TOKEN',
  'SECRET',
  'KEY',
  'AUTH',
  'PASS',
  'PASSWORD',
  'CREDENTIAL',
  'COOKIE',
]

/** What the docker CLI prints when no daemon answers: the command never ran. */
const DAEMON_UNREACHABLE =
  /failed to connect to the docker api|cannot connect to the docker daemon|is the docker daemon running/i

/**
 * What the docker CLI prints when the image could not be had: a credential helper missing from
 * PATH, a registry refusing or rate limiting the pull. The container never started.
 */
const IMAGE_UNAVAILABLE =
  /error getting credentials|docker-credential-[\w.-]+[^\n]*(?:not found|no such file)|pull access denied|manifest unknown|toomanyrequests|error response from daemon/i

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

export class DockerSandbox {
  private defaultImage: string
  private defaultTimeoutMs: number
  private spawnFn: SpawnFunction
  private daemonPollMs: number
  private daemonWaitMs: number

  constructor(options?: {
    defaultImage?: string
    defaultTimeoutMs?: number
    spawnFn?: SpawnFunction
    /** How often to ask a daemon that was just started. Tests shrink this. */
    daemonPollMs?: number
    /** How long a just-started daemon may take to answer. Tests shrink this. */
    daemonWaitMs?: number
  }) {
    this.defaultImage = options?.defaultImage ?? 'node:22-bookworm-slim'
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 60000
    this.spawnFn = options?.spawnFn ?? ((cmd, args) => spawn(cmd, args, { env: dockerEnv() }))
    this.daemonPollMs = options?.daemonPollMs ?? DAEMON_POLL_MS
    this.daemonWaitMs = options?.daemonWaitMs ?? DAEMON_WAIT_MS
  }

  /**
   * Force-removes every container this class started for `runId`. The daemon
   * outlives the worker: a worker killed mid-test leaves its container
   * running with no timeout left to stop it, and a `docker rm -f` on the
   * timeout path can fail unnoticed. Called before a run's first container
   * and when the run is disposed. Never throws; the daemon may be gone.
   */
  async removeRunContainers(runId: string): Promise<void> {
    const listed = await this.docker(['ps', '-aq', '--filter', `label=${RUN_LABEL}=${runId}`])
    const ids = listed.stdout.split(/\s+/).filter((id) => id.length > 0)
    if (ids.length === 0) return
    await this.docker(['rm', '-f', ...ids])
  }

  /**
   * Whether the named container is running, and its exit code once it has
   * stopped. Null when the daemon cannot say (container gone, daemon down).
   * A detached app container that crashed on start has stopped before a
   * probe container can join its network namespace. Never throws.
   */
  async containerState(
    containerName: string,
  ): Promise<{ running: boolean; exitCode: number | null } | null> {
    if (!CONTAINER_NAME_REGEX.test(containerName)) return null
    const inspected = await this.docker([
      'inspect',
      '--format',
      '{{.State.Running}} {{.State.ExitCode}}',
      containerName,
    ])
    if (!inspected.ok) return null
    const [running, exitCode] = inspected.stdout.trim().split(/\s+/)
    if (running !== 'true' && running !== 'false') return null
    const code = Number(exitCode)
    return { running: running === 'true', exitCode: Number.isInteger(code) ? code : null }
  }

  /**
   * Pulls `image` ahead of the first run, so that run does not wait on the
   * registry. Resolves to false, and never throws, when the daemon or the
   * registry is unreachable: the next `docker run` pulls on its own.
   */
  async pullImage(image: string): Promise<boolean> {
    const pulled = await this.docker(['pull', '--quiet', image], PULL_TIMEOUT_MS)
    return pulled.ok
  }

  /**
   * Why no container could run `image` now, or null when one can: the daemon answers and the
   * image is on disk or pulls. Asked before a heal spends a repair on a candidate nothing could
   * test. A daemon that is installed but stopped is started first; a heal should not wait out
   * a retry just because Docker Desktop was quit. Never throws.
   */
  async unavailable(image = this.defaultImage): Promise<string | null> {
    if (!(await this.ensureDaemon())) {
      return 'Docker is not running, so no fix could be tested.'
    }
    if ((await this.docker(['image', 'inspect', '--format', '{{.Id}}', image])).ok) return null
    const pulled = await this.docker(['pull', '--quiet', image], PULL_TIMEOUT_MS)
    if (pulled.ok) return null
    const helper = /docker-credential-[\w.-]+/.exec(pulled.stderr)?.[0]
    return helper
      ? `Docker could not pull ${image}: ${helper} is not on the worker's PATH.`
      : `Docker could not pull ${image}, so no fix could be tested.`
  }

  /**
   * True when the daemon answers. Starts it when it does not. Launchers run beside the poll:
   * `docker desktop start` can sit for its whole timeout when the engine is down, and that must
   * not postpone opening the app.
   */
  private async ensureDaemon(): Promise<boolean> {
    if (await this.daemonUp()) return true
    const launched = this.launchDocker()
    let settled: boolean | null = null
    void launched.then((ok) => {
      settled = ok
    })
    const deadline = Date.now() + this.daemonWaitMs
    for (;;) {
      // After the launchers close. A miss here must not sit out the boot window.
      await delay(0)
      if (settled === false) return false
      if (await this.daemonUp()) return true
      if (Date.now() >= deadline) return false
      await delay(this.daemonPollMs)
    }
  }

  private daemonUp(): Promise<boolean> {
    return this.docker(['version', '--format', '{{.Server.Version}}']).then((result) => result.ok)
  }

  /**
   * Resolves on the first launcher that starts, without waiting for the others. `docker desktop
   * start` returns when the engine is listening; opening the app returns at once.
   */
  private launchDocker(): Promise<boolean> {
    const attempts = [
      this.docker(['desktop', 'start'], DESKTOP_START_TIMEOUT_MS).then((result) => result.ok),
      ...dockerLaunches().map((launch) =>
        this.cli(launch.command, launch.args).then((result) => result.ok),
      ),
    ]
    return new Promise((resolve) => {
      if (attempts.length === 0) {
        resolve(false)
        return
      }
      let pending = attempts.length
      for (const attempt of attempts) {
        void attempt.then((ok) => {
          if (ok) {
            resolve(true)
            return
          }
          pending -= 1
          if (pending === 0) resolve(false)
        })
      }
    })
  }

  /** A short docker CLI call. `ok` is false, with empty stdout, when it fails or hangs. */
  private docker(
    args: string[],
    timeoutMs = CLI_TIMEOUT_MS,
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return this.cli('docker', args, timeoutMs)
  }

  /** A short CLI call. `ok` is false, with empty stdout, when it fails or hangs. */
  private cli(
    command: string,
    args: string[],
    timeoutMs = CLI_TIMEOUT_MS,
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let proc: ChildProcess
      let stderr = ''
      const failed = () => ({ ok: false, stdout: '', stderr })
      try {
        proc = this.spawnFn(command, args)
      } catch {
        return resolve(failed())
      }
      let stdout = ''
      const timer = setTimeout(() => {
        proc.kill('SIGKILL')
        resolve(failed())
      }, timeoutMs)
      proc.stdout?.setEncoding('utf8')
      proc.stdout?.on('data', (chunk: string) => {
        stdout += chunk
      })
      proc.stderr?.setEncoding('utf8')
      proc.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4_000)
      })
      proc.on('error', () => {
        clearTimeout(timer)
        resolve(failed())
      })
      proc.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve(code === 0 ? { ok: true, stdout, stderr } : failed())
      })
    })
  }

  async run(options: SandboxExecutionOptions): Promise<SandboxResult> {
    const startTime = Date.now()

    if (!options.workspacePath || !path.isAbsolute(options.workspacePath)) {
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Invalid workspacePath: "${options.workspacePath}". Path must be absolute to prevent named-volume creation.`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_WORKSPACE',
      }
    }

    if (!fs.existsSync(options.workspacePath)) {
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Workspace path does not exist: "${options.workspacePath}".`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_WORKSPACE',
      }
    }

    try {
      const stats = fs.statSync(options.workspacePath)
      if (!stats.isDirectory()) {
        return {
          success: false,
          exitCode: null,
          stdout: '',
          stderr: `Workspace path is not a directory: "${options.workspacePath}".`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INVALID_WORKSPACE',
        }
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err)
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Failed to inspect workspace path: ${errMsg}`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_WORKSPACE',
      }
    }

    if (options.cacheDir !== undefined && !path.isAbsolute(options.cacheDir)) {
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Invalid cacheDir: "${options.cacheDir}". Path must be absolute to prevent named-volume creation.`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_WORKSPACE',
      }
    }

    if (options.containerName !== undefined) {
      if (!CONTAINER_NAME_REGEX.test(options.containerName)) {
        return {
          success: false,
          exitCode: null,
          stdout: '',
          stderr: `Invalid containerName: "${options.containerName}". Must match ${CONTAINER_NAME_REGEX}.`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INVALID_ARGUMENT',
        }
      }
    }

    if (options.networkContainer !== undefined) {
      if (!CONTAINER_NAME_REGEX.test(options.networkContainer)) {
        return {
          success: false,
          exitCode: null,
          stdout: '',
          stderr: `Invalid networkContainer: "${options.networkContainer}". Must match ${CONTAINER_NAME_REGEX}.`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INVALID_ARGUMENT',
        }
      }
    }

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    const image = options.image ?? this.defaultImage
    const memoryLimit = options.memoryLimit ?? '1g'
    const cpuLimit = options.cpuLimit ?? '1.0'
    const pidsLimit = options.pidsLimit ?? '100'
    const network = options.network ?? 'none'
    const runId = options.runId ?? 'run'
    const user = options.user ?? 'node'

    if (!ALLOWED_SANDBOX_NETWORKS.has(network)) {
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Disallowed sandbox network "${network}": only "none" and "bridge" are allowed.`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_ARGUMENT',
      }
    }

    if (!SAFE_CONTAINER_USER.test(user) || isUnsafeRootUser(user)) {
      return {
        success: false,
        exitCode: null,
        stdout: '',
        stderr: `Disallowed sandbox user "${user}": container must run as a non-root user.`,
        timedOut: false,
        durationMs: Date.now() - startTime,
        reason: 'INVALID_ARGUMENT',
      }
    }
    const containerName =
      options.containerName ??
      `adamant-sb-${runId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

    const resolvedPath = path.resolve(options.workspacePath)

    const mountedDestinations = new Set<string>()
    mountedDestinations.add('/workspace')

    let targetWorkdir = '/workspace'
    if (options.workdir && options.workdir.trim()) {
      const rel = options.workdir.trim().replace(/\\/g, '/').replace(/^\/+/, '')
      const posixTarget = path.posix.normalize(path.posix.join('/workspace', rel))
      if (posixTarget === '/workspace' || posixTarget.startsWith('/workspace/')) {
        targetWorkdir = posixTarget
      }
    }

    const dockerArgs: string[] = [
      'run',
      options.detached ? '-d' : '--rm',
      '--name',
      containerName,
      '--label',
      `${RUN_LABEL}=${runId}`,
    ]

    if (options.networkContainer) {
      dockerArgs.push('--network', `container:${options.networkContainer}`)
    } else {
      dockerArgs.push('--network', network)
    }

    dockerArgs.push(
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      String(pidsLimit),
      '--user',
      user,
      '--memory',
      memoryLimit,
      '--cpus',
      cpuLimit,
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=64m',
      '--mount',
      options.readOnlyWorkspace
        ? `type=bind,src=${resolvedPath},dst=/workspace,readonly`
        : `type=bind,src=${resolvedPath},dst=/workspace`,
      '-w',
      targetWorkdir,
    )

    // The worktree must stay writable (installs and tests write to it), but
    // the repository under it must not: the host runs `git commit` and `git
    // push` against this `.git` after the container exits, so a test or a
    // postinstall script that rewrote `.git/config` (remote URL, http.proxy,
    // hooksPath) or the index would steer the host's push, and the
    // installation token, wherever it liked. Docker applies nested mounts
    // innermost last, so this bind shadows `.git` inside the workspace mount.
    if (isDirectory(path.join(resolvedPath, '.git'))) {
      mountedDestinations.add('/workspace/.git')
      dockerArgs.push(
        '--mount',
        `type=bind,src=${path.join(resolvedPath, '.git')},dst=/workspace/.git,readonly`,
      )
    }

    // The package cache for this repository, so a warm install reads tarballs
    // from disk instead of the registry. The provider builds the path from the
    // repository id; nothing from another repository is ever mounted here.
    if (options.cacheDir !== undefined) {
      if (mountedDestinations.has(CACHE_MOUNT)) {
        return {
          success: false,
          exitCode: null,
          stdout: '',
          stderr: `Mount collision: destination "${CACHE_MOUNT}" mounted multiple times.`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INVALID_MOUNT',
        }
      }
      mountedDestinations.add(CACHE_MOUNT)
      dockerArgs.push(
        '--mount',
        options.readOnlyCache
          ? `type=bind,src=${path.resolve(options.cacheDir)},dst=${CACHE_MOUNT},readonly`
          : `type=bind,src=${path.resolve(options.cacheDir)},dst=${CACHE_MOUNT}`,
      )
    }

    // Extra vetted bind mounts
    if (options.extraMounts && options.extraMounts.length > 0) {
      let tempRoot: string
      try {
        tempRoot = fs.realpathSync(os.tmpdir())
      } catch {
        tempRoot = os.tmpdir()
      }

      for (const extra of options.extraMounts) {
        const dst = path.posix.normalize(extra.containerPath)
        if (!ALLOWED_CONTAINER_MOUNT_DESTINATIONS.has(dst)) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `Unapproved container mount destination: "${dst}".`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        if (mountedDestinations.has(dst)) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `Mount collision: destination "${dst}" mounted multiple times.`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        // Overlap checking (except allowed nested shadow /workspace/.git inside /workspace)
        for (const existing of mountedDestinations) {
          if (existing !== '/workspace' && existing !== '/workspace/.git') {
            if (dst.startsWith(`${existing}/`) || existing.startsWith(`${dst}/`)) {
              return {
                success: false,
                exitCode: null,
                stdout: '',
                stderr: `Mount overlap: destination "${dst}" overlaps with "${existing}".`,
                timedOut: false,
                durationMs: Date.now() - startTime,
                reason: 'INVALID_MOUNT',
              }
            }
          }
        }

        if (!extra.hostPath || !path.isAbsolute(extra.hostPath)) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `Invalid hostPath in extraMounts: "${extra.hostPath}". Path must be absolute.`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        if (!fs.existsSync(extra.hostPath)) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `hostPath in extraMounts does not exist: "${extra.hostPath}".`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        let realHostPath: string
        try {
          realHostPath = fs.realpathSync(extra.hostPath)
        } catch (err: unknown) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `Failed to resolve realpath for "${extra.hostPath}": ${String(err)}`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        // Restrict extraMounts host paths to OS temp directory to reject arbitrary host filesystem mounts
        const relToTemp = path.relative(tempRoot, realHostPath)
        if (relToTemp.startsWith('..') || path.isAbsolute(relToTemp)) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `hostPath "${realHostPath}" is outside allowed temp directory.`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        // Strict read-only enforcement for canary mount
        if (dst === '/adamant-canary' && extra.readonly === false) {
          return {
            success: false,
            exitCode: null,
            stdout: '',
            stderr: `Mount destination "${dst}" must be readonly.`,
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INVALID_MOUNT',
          }
        }

        mountedDestinations.add(dst)
        const isRo = extra.readonly !== false ? ',readonly' : ''
        dockerArgs.push('--mount', `type=bind,src=${realHostPath},dst=${dst}${isRo}`)
      }
    }

    let envFilePath: string | null = null
    if (options.env && Object.keys(options.env).length > 0) {
      const safeLines: string[] = []
      for (const [key, val] of Object.entries(options.env)) {
        if (!SAFE_ENV_KEY.test(key)) continue
        const isSecret = FORBIDDEN_SECRET_KEYS.some((f) => key.toUpperCase().includes(f))
        if (!isSecret && redactText(val) === val) {
          const sanitizedVal = val.replace(/[\r\n]+/g, ' ')
          safeLines.push(`${key}=${sanitizedVal}`)
        }
      }
      if (safeLines.length > 0) {
        envFilePath = path.join(
          os.tmpdir(),
          `sb-env-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.env`,
        )
        fs.writeFileSync(envFilePath, safeLines.join('\n'), { mode: 0o600 })
        dockerArgs.push('--env-file', envFilePath)
      }
    }

    dockerArgs.push(image, 'sh', '-c', options.command)

    return new Promise<SandboxResult>((resolve) => {
      let stdout = ''
      let stderr = ''
      let timedOut = false

      const cleanupEnv = () => {
        if (envFilePath && fs.existsSync(envFilePath)) {
          try {
            fs.unlinkSync(envFilePath)
          } catch {
            /* ignore cleanup failure */
          }
        }
      }

      let proc: ChildProcess
      try {
        proc = this.spawnFn('docker', dockerArgs)
      } catch (err: unknown) {
        cleanupEnv()
        const errMsg = err instanceof Error ? err.message : String(err)
        return resolve({
          success: false,
          exitCode: null,
          stdout: '',
          stderr: `Failed to spawn docker process: ${errMsg}`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INFRA_FAILURE',
          error: errMsg,
        })
      }

      proc.stdout?.setEncoding('utf8')
      proc.stderr?.setEncoding('utf8')

      const timer = setTimeout(() => {
        timedOut = true
        try {
          proc.kill('SIGKILL')
        } catch {
          /* ignore kill failure if process already stopped */
        }
        const rm = this.spawnFn('docker', ['rm', '-f', containerName])
        const onCleanup = () => {
          cleanupEnv()
          resolve({
            success: false,
            exitCode: null,
            stdout,
            stderr: stderr + '\n[sandbox] Container execution timed out and was killed.',
            timedOut: true,
            durationMs: Date.now() - startTime,
            reason: 'TIMEOUT',
          })
        }
        rm.on('close', onCleanup)
        rm.on('error', onCleanup)
      }, timeoutMs)

      proc.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        if (stdout.length > MAX_BUFFER_BYTES) {
          stdout = stdout.slice(-MAX_BUFFER_BYTES)
        }
      })

      proc.stderr?.on('data', (chunk: string) => {
        stderr += chunk
        if (stderr.length > MAX_BUFFER_BYTES) {
          stderr = stderr.slice(-MAX_BUFFER_BYTES)
        }
      })

      proc.on('error', (err: Error) => {
        clearTimeout(timer)
        cleanupEnv()
        resolve({
          success: false,
          exitCode: null,
          stdout,
          stderr: stderr + `\n[sandbox infra failure] ${err.message}`,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'INFRA_FAILURE',
          error: err.message,
        })
      })

      proc.on('close', (code: number | null) => {
        if (timedOut) return
        clearTimeout(timer)
        cleanupEnv()
        // `docker run` exits 125 when the daemon itself failed; the command never ran, so the
        // candidate is not at fault and must not spend a repair attempt.
        if (code === 125) {
          resolve({
            success: false,
            exitCode: code,
            stdout,
            stderr: stderr + '\n[sandbox infra failure] docker could not start the container',
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INFRA_FAILURE',
            error: 'docker could not start the container',
          })
          return
        }
        // The CLI exits 1, not 125, when it cannot reach the daemon at all (Docker Desktop is not
        // running). Nothing ran, so this is not a verdict on the candidate.
        if (code !== 0 && DAEMON_UNREACHABLE.test(stderr)) {
          resolve({
            success: false,
            exitCode: code,
            stdout,
            stderr: stderr + '\n[sandbox infra failure] the docker daemon is not running',
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INFRA_FAILURE',
            error: 'the docker daemon is not running',
          })
          return
        }
        // A pull that failed exits 125 or, with a missing credential helper, 127, before the
        // container printed anything. That is no verdict on the candidate either.
        if (code !== 0 && stdout.trim() === '' && IMAGE_UNAVAILABLE.test(stderr)) {
          resolve({
            success: false,
            exitCode: code,
            stdout,
            stderr: stderr + '\n[sandbox infra failure] docker could not get the sandbox image',
            timedOut: false,
            durationMs: Date.now() - startTime,
            reason: 'INFRA_FAILURE',
            error: 'docker could not get the sandbox image',
          })
          return
        }
        resolve({
          success: code === 0,
          exitCode: code,
          stdout,
          stderr,
          timedOut: false,
          durationMs: Date.now() - startTime,
          reason: 'COMPLETED',
        })
      })
    })
  }
}
