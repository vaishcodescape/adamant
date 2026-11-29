import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROVIDER_BINARIES, type HealEffort, type HealProvider } from '@adamant/contract'
import { CONTROL_TOKEN_ENV } from './control-env.ts'
import {
  DETACH_FOR_TREE_KILL,
  killTree,
  launchPlan,
  runInBackground,
  type LaunchPlan,
} from '../../shared/process.ts'

/**
 * PATH, then the places these CLIs install to that a service's PATH often leaves out. Mirrors
 * `providerSearchDirs` in apps/desktop/src/main/providers-detect.mts.
 */
export function cliSearchDirs(env: NodeJS.ProcessEnv, home: string, platform: string): string[] {
  const separator = platform === 'win32' ? ';' : ':'
  const fromPath = (env.PATH ?? '').split(separator).filter((dir) => dir.length > 0)
  const extra =
    platform === 'win32'
      ? [`${home}\\AppData\\Roaming\\npm`, `${home}\\.local\\bin`]
      : [`${home}/.local/bin`, `${home}/.claude/local`, '/opt/homebrew/bin', '/usr/local/bin']
  return [...new Set([...fromPath, ...extra])]
}

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The provider's CLI on this machine, or null. `ADAMANT_<PROVIDER>_CLI` names one explicitly. */
export function findCli(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = executable,
): string | null {
  if (provider === 'openrouter') return null
  const configured = env[`ADAMANT_${provider.toUpperCase()}_CLI`]?.trim()
  if (configured) return exists(configured) ? configured : null
  const platform = process.platform
  const base = PROVIDER_BINARIES[provider]
  // A native binary first: it starts directly, where an npm shim has to be resolved to its script.
  const names = platform === 'win32' ? [`${base}.exe`, `${base}.cmd`, base] : [base]
  for (const dir of cliSearchDirs(env, env.HOME ?? homedir(), platform)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (exists(candidate)) return candidate
    }
  }
  return null
}

const SHARED_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'SystemRoot',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
] as const

/**
 * What a full-access turn's tools need on top of that: the SSH agent and GitHub CLI settings to
 * push with, and the proxy and certificate settings a network behind one cannot work without.
 */
const FULL_ACCESS_ENV = [
  'SSH_AUTH_SOCK',
  'GH_CONFIG_DIR',
  'GH_HOST',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'DOCKER_HOST',
] as const

/**
 * The environment a CLI runs with: enough to find its own login, and nothing of the worker's.
 * The worker holds the database URL, the GitHub App key and model API keys, and a CLI working on
 * someone's repository reads text that may try to talk it into printing its environment. That
 * holds for a full-access turn too, which gets the user's own tools and still none of those.
 * `loginEnv` is where this provider keeps its login; its adapter names it.
 */
export function cliEnvironmentFor(
  loginEnv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  fullAccess = false,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const name of [
    ...SHARED_ENV,
    CONTROL_TOKEN_ENV,
    ...loginEnv,
    ...(fullAccess ? FULL_ACCESS_ENV : []),
  ]) {
    const value = env[name]
    if (value !== undefined && value !== '') result[name] = value
  }
  result.NO_COLOR = '1'
  result.TERM = 'dumb'
  result.CI = '1'
  return result
}

/**
 * An MCP server a turn is given besides the CLI's own. Its token travels in the CLI's
 * environment under `tokenEnv`, so it is never an argument or a file in the checkout.
 */
export interface CliMcpServer {
  readonly name: string
  readonly url: string
  readonly tokenEnv: string
}

/**
 * The package registries a sandboxed turn may reach, so the agent can install what the task
 * needs. Nothing else: a tool it starts cannot post the checkout anywhere. A full-access turn
 * does not use this list; its network is the machine's.
 */
export const PACKAGE_REGISTRIES = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'crates.io',
  'index.crates.io',
  'static.crates.io',
  'proxy.golang.org',
  'sum.golang.org',
  'rubygems.org',
  'repo.maven.apache.org',
] as const

export type CliNetwork = 'none' | 'packages'

export interface CliInvocation {
  readonly args: string[]
  /** Sent on stdin, so a long prompt never meets the argument length limit. */
  readonly stdin: string | null
}

export interface CliInvocationInput {
  readonly prompt: string
  readonly model?: string | undefined
  readonly effort?: HealEffort | undefined
  readonly lastMessageFile: string
  /**
   * The agent may start tools inside the provider's sandbox, use them, and the process group is
   * closed with the turn. Absent on a heal, which keeps file tools and lets the Docker sandbox
   * run the tests.
   */
  readonly commandTools?: boolean
  /** What those tools may reach. `packages` is a sandboxed turn; absent means nothing. */
  readonly network?: CliNetwork | undefined
  /**
   * The user gave this turn full access: every tool the CLI has, outside any sandbox, with the
   * network open and nothing waiting for an approval. It takes the place of `commandTools`.
   */
  readonly fullAccess?: boolean
  /**
   * Write files in the checkout without a shell. Cursor needs `--force` for that; the permissions
   * file still denies shell unless `commandTools` or `fullAccess` is set.
   */
  readonly fileEdits?: boolean
  readonly mcpServers?: readonly CliMcpServer[] | undefined
  /** A session this CLI reported earlier, to carry on with its context instead of starting cold. */
  readonly resume?: string | undefined
}

export const trimmedModel = (input: CliInvocationInput): string | undefined =>
  input.model?.trim() ? input.model.trim() : undefined

// Session ids come back from the CLI's own output; anything else is not passed on as an argument.
// It must not start with a dash, or the CLI would read it as a flag.
const SESSION_ID = /^[A-Za-z0-9][\w-]{7,127}$/
export const resumeOf = (input: CliInvocationInput): string | undefined =>
  input.resume !== undefined && SESSION_ID.test(input.resume) ? input.resume : undefined

export interface CliOutcome {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  /** It was stopped for printing nothing for `idleTimeoutMs`, not for running too long. */
  readonly idle?: boolean
}

export type CliRunner = (input: {
  readonly binary: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: Record<string, string>
  readonly stdin: string | null
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs: number
  /**
   * The run is stopped when stdout and stderr stay silent this long. A streaming CLI prints an
   * event per step, so silence means it is stuck, and a stuck run should not hold its slot for
   * the whole `timeoutMs`.
   */
  readonly idleTimeoutMs?: number | undefined
  /**
   * Someone is waiting on this run, so it keeps normal priority. Unset, it runs below normal
   * priority like other background work (heals, usage reads).
   */
  readonly foreground?: boolean | undefined
  /** Each complete stdout line as it arrives, for the live event stream. */
  readonly onLine?: ((line: string) => void) | undefined
}) => Promise<CliOutcome>

const MAX_OUTPUT = 2_000_000
/** How long a CLI's last output may take to arrive after it exits. */
const EXIT_GRACE_MS = 1500

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk
  // The end says how the run finished, so the start is what gets dropped.
  return next.length > MAX_OUTPUT ? next.slice(next.length - MAX_OUTPUT) : next
}

/**
 * Runs a CLI to completion with bounded output, below normal priority so the app and the
 * person's own work stay responsive. A timeout or an abort ends the whole process tree: the CLIs
 * start helpers of their own that would otherwise outlive the heal.
 */
export const runCli: CliRunner = (input) =>
  new Promise((resolve, reject) => {
    input.signal?.throwIfAborted()
    let plan: LaunchPlan
    try {
      plan = launchPlan(input.binary, input.args)
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    const child = spawn(plan.command, [...plan.args], {
      cwd: input.cwd,
      env: { ...input.env, ...plan.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: DETACH_FOR_TREE_KILL,
      windowsHide: true,
    })
    if (input.foreground !== true) runInBackground(child)
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let idle = false
    let pendingLine = ''
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      killTree(child, 'SIGTERM')
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 5000)
      killTimer.unref()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, input.timeoutMs)
    const active = (): void => {
      if (input.idleTimeoutMs === undefined) return
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        timedOut = true
        idle = true
        stop()
      }, input.idleTimeoutMs)
    }
    active()
    const onAbort = (): void => stop()
    input.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      active()
      stdout = appendBounded(stdout, chunk)
      if (input.onLine === undefined) return
      const lines = (pendingLine + chunk).split('\n')
      pendingLine = lines.pop() ?? ''
      // A listener that throws must not take the run down with it.
      for (const line of lines) {
        try {
          input.onLine(line)
        } catch {
          // Progress is best-effort; the reply is read from stdout either way.
        }
      }
      if (pendingLine.length > MAX_OUTPUT) pendingLine = ''
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      active()
      stderr = appendBounded(stderr, chunk)
    })
    child.stdin.on('error', () => {
      // A CLI that exits before reading its prompt reports that on its own exit.
    })
    let settled = false
    let exitTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      clearTimeout(timer)
      clearTimeout(idleTimer)
      clearTimeout(exitTimer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      input.signal?.removeEventListener('abort', onAbort)
    }
    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      cleanup()
      if (input.signal?.aborted) {
        reject(input.signal.reason instanceof Error ? input.signal.reason : new Error('Aborted'))
        return
      }
      if (pendingLine.trim() !== '' && input.onLine !== undefined) {
        try {
          input.onLine(pendingLine)
        } catch {
          // As above.
        }
      }
      resolve({ code, stdout, stderr, timedOut, ...(idle ? { idle } : {}) })
    }
    // `close` waits for every holder of the output pipes. A server the CLI started and left
    // running keeps them open after the CLI itself is gone, which would hold the turn until the
    // idle timeout and then report it as stuck. Once the CLI has exited, give its last output a
    // moment to arrive, then end the turn and what it left behind.
    child.on('exit', (code) => {
      exitTimer = setTimeout(() => {
        killTree(child, 'SIGKILL')
        finish(code)
      }, EXIT_GRACE_MS)
    })
    child.on('close', (code) => finish(code))
    if (input.stdin === null) child.stdin.end()
    else child.stdin.end(input.stdin)
  })

/** What a CLI's run said: its final message, or the error it ended on. */
export interface CliReply {
  readonly text: string
  readonly error: string | null
}

const tail = (text: string): string => text.trim().slice(-2000)

const timeoutReason = (outcome: CliOutcome): string =>
  outcome.idle === true
    ? 'The CLI stopped making progress (no output for too long), so it was stopped.'
    : 'The CLI did not finish in time.'

/**
 * For a CLI that writes its last message to a file. A failed exit carries the tail of its output,
 * which is where these CLIs say they hit a limit or need a login.
 */
export function readLastMessageReply(
  label: string,
  outcome: CliOutcome,
  lastMessage: string | null,
): CliReply {
  if (outcome.timedOut) return { text: '', error: timeoutReason(outcome) }
  if (outcome.code === 0) return { text: (lastMessage ?? '').trim(), error: null }
  return {
    text: '',
    error: tail(`${outcome.stderr}\n${outcome.stdout}`) || `${label} exited with an error.`,
  }
}

/** For a CLI whose last stdout line is one JSON object with `result` and `is_error`. */
export function readJsonReply(label: string, outcome: CliOutcome): CliReply {
  if (outcome.timedOut) return { text: '', error: timeoutReason(outcome) }
  const line = outcome.stdout
    .trim()
    .split('\n')
    .reverse()
    .find((candidate) => candidate.trim().startsWith('{'))
  if (line !== undefined) {
    try {
      const parsed = JSON.parse(line) as { result?: unknown; is_error?: unknown; subtype?: unknown }
      const text = typeof parsed.result === 'string' ? parsed.result : ''
      if (parsed.is_error === true || (outcome.code !== 0 && outcome.code !== null)) {
        return { text: '', error: tail(text || String(parsed.subtype ?? '') || outcome.stderr) }
      }
      return { text, error: null }
    } catch {
      // Fall through to the raw output.
    }
  }
  if (outcome.code === 0) return { text: tail(outcome.stdout), error: null }
  return {
    text: '',
    error:
      tail(`${outcome.stderr}\n${outcome.stdout}`) ||
      `${label} exited with ${String(outcome.code)}.`,
  }
}
