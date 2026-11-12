import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type HealEffort, type HealProvider } from '@adamant/contract'

/** The binary each provider's CLI installs. Mirrors `PROVIDER_BINARIES` in electron/main. */
export const CLI_BINARIES: Readonly<Record<HealProvider, string>> = {
  codex: 'codex',
  claude: 'claude',
  cursor: 'cursor-agent',
}

/**
 * PATH, then the places these CLIs install to that a service's PATH often leaves out. Mirrors
 * `providerSearchDirs` in electron/main/src/providers-detect.mts.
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
  const configured = env[`ADAMANT_${provider.toUpperCase()}_CLI`]?.trim()
  if (configured) return exists(configured) ? configured : null
  const platform = process.platform
  const base = CLI_BINARIES[provider]
  const names = platform === 'win32' ? [`${base}.cmd`, `${base}.exe`, base] : [base]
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

/** Where each CLI keeps its login, which it needs and nothing else does. */
const PROVIDER_ENV: Readonly<Record<HealProvider, readonly string[]>> = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR'],
  cursor: ['CURSOR_API_KEY', 'CURSOR_CONFIG_DIR'],
}

/**
 * The environment a CLI runs with: enough to find its own login, and nothing of the worker's.
 * The worker holds the database URL, the GitHub App key and model API keys, and a CLI working on
 * someone's repository reads text that may try to talk it into printing its environment.
 */
export function cliEnvironment(
  provider: HealProvider,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const name of [...SHARED_ENV, ...PROVIDER_ENV[provider]]) {
    const value = env[name]
    if (value !== undefined && value !== '') result[name] = value
  }
  result.NO_COLOR = '1'
  result.TERM = 'dumb'
  result.CI = '1'
  return result
}

/** Claude Code's file tools. Shell, web and sub-agents are refused, so the sandbox runs code. */
const CLAUDE_TOOLS = ['Read', 'Edit', 'MultiEdit', 'Write', 'Glob', 'Grep', 'LS']
const CLAUDE_DENIED = ['Bash', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit']

/**
 * Cursor's agent reads this from the project. It may read and write the checkout and run no
 * shell command; the file is removed before the diff is taken.
 */
export const CURSOR_PERMISSIONS_FILE = '.cursor/cli.json'
export const CURSOR_PERMISSIONS = JSON.stringify({
  permissions: { allow: ['Read(**)', 'Write(**)'], deny: ['Shell(*)'] },
})

export interface CliInvocation {
  readonly args: string[]
  /** Sent on stdin, so a long prompt never meets the argument length limit. */
  readonly stdin: string | null
}

/**
 * The headless command for one repair turn, checked against each CLI's own `--help`. None of
 * them may run a shell outside a sandbox: Claude Code gets file tools only, Cursor has no shell
 * permission and a sandbox, and Codex runs in its own workspace-write sandbox. Codex writes its
 * final message to `lastMessageFile`; the other two print a JSON result. Cursor puts effort in
 * the model's id, so it takes none.
 */
export function cliInvocation(
  provider: HealProvider,
  input: {
    readonly prompt: string
    readonly model?: string | undefined
    readonly effort?: HealEffort | undefined
    readonly lastMessageFile: string
  },
): CliInvocation {
  const model = input.model?.trim() ? input.model.trim() : undefined
  switch (provider) {
    case 'claude':
      return {
        args: [
          '-p',
          '--output-format',
          'json',
          '--permission-mode',
          'acceptEdits',
          // Nobody is there to answer a prompt, so anything that would ask is refused.
          '--permission-prompts',
          'none',
          ...(model ? ['--model', model] : []),
          ...(input.effort ? ['--effort', input.effort] : []),
          '--allowedTools',
          ...CLAUDE_TOOLS,
          '--disallowedTools',
          ...CLAUDE_DENIED,
        ],
        stdin: input.prompt,
      }
    case 'cursor':
      // No --force: a shell command needs an approval nobody is there to give, and the sandbox
      // holds anything that runs anyway. --trust answers the workspace prompt a fresh checkout gets.
      return {
        args: [
          '-p',
          '--output-format',
          'json',
          '--trust',
          '--sandbox',
          'enabled',
          ...(model ? ['--model', model] : []),
          input.prompt,
        ],
        stdin: null,
      }
    case 'codex':
      return {
        args: [
          'exec',
          '--sandbox',
          'workspace-write',
          '--skip-git-repo-check',
          '--output-last-message',
          input.lastMessageFile,
          ...(input.effort ? ['-c', `model_reasoning_effort="${input.effort}"`] : []),
          ...(model ? ['--model', model] : []),
          '-',
        ],
        stdin: input.prompt,
      }
  }
}

export interface CliOutcome {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

export type CliRunner = (input: {
  readonly binary: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: Record<string, string>
  readonly stdin: string | null
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs: number
}) => Promise<CliOutcome>

const MAX_OUTPUT = 2_000_000

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk
  // The end says how the run finished, so the start is what gets dropped.
  return next.length > MAX_OUTPUT ? next.slice(next.length - MAX_OUTPUT) : next
}

/**
 * Runs a CLI to completion with bounded output. A timeout or an abort ends the whole process
 * group: the CLIs start helpers of their own that would otherwise outlive the heal.
 */
export const runCli: CliRunner = (input) =>
  new Promise((resolve, reject) => {
    input.signal?.throwIfAborted()
    const posix = process.platform !== 'win32'
    const child = spawn(input.binary, [...input.args], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: posix,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      const signalTree = (signal: NodeJS.Signals): void => {
        try {
          if (posix && child.pid !== undefined) process.kill(-child.pid, signal)
          else child.kill(signal)
        } catch {
          // Already gone.
        }
      }
      signalTree('SIGTERM')
      killTimer = setTimeout(() => signalTree('SIGKILL'), 5000)
      killTimer.unref()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, input.timeoutMs)
    const onAbort = (): void => stop()
    input.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = appendBounded(stdout, chunk)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = appendBounded(stderr, chunk)
    })
    child.stdin.on('error', () => {
      // A CLI that exits before reading its prompt reports that on its own exit.
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      input.signal?.removeEventListener('abort', onAbort)
      if (input.signal?.aborted) {
        reject(input.signal.reason instanceof Error ? input.signal.reason : new Error('Aborted'))
        return
      }
      resolve({ code, stdout, stderr, timedOut })
    })
    if (input.stdin === null) child.stdin.end()
    else child.stdin.end(input.stdin)
  })

/** What a CLI's run said: its final message, or the error it ended on. */
export interface CliReply {
  readonly text: string
  readonly error: string | null
}

/**
 * Reads the final message. Claude Code and Cursor print one JSON object (`result`, `is_error`);
 * Codex wrote its last message to a file. A non-zero exit with nothing parseable is an error
 * carrying the tail of stderr, which is where all three say they hit a limit or need a login.
 */
export function readCliReply(
  provider: HealProvider,
  outcome: CliOutcome,
  lastMessage: string | null,
): CliReply {
  const tail = (text: string): string => text.trim().slice(-2000)
  if (outcome.timedOut) return { text: '', error: 'The CLI did not finish in time.' }
  if (provider === 'codex') {
    if (outcome.code === 0) return { text: (lastMessage ?? '').trim(), error: null }
    return {
      text: '',
      error: tail(`${outcome.stderr}\n${outcome.stdout}`) || 'Codex exited with an error.',
    }
  }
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
      `${provider} exited with ${String(outcome.code)}.`,
  }
}
