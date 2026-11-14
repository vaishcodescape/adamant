import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import {
  DETACH_FOR_TREE_KILL,
  killTree,
  launchPlan,
  runInBackground,
} from '../../../../server/shared/process.ts'
import type { ProviderUsageWindow } from '@adamant/desktop-contract'
import {
  claudeWindowsFromUsageText,
  codexLimitsFromRateLimits,
  planName,
} from './provider-usage.mjs'

/**
 * The account's live subscription limits, asked of the provider's own CLI the way its own
 * `/usage` screen asks: Codex's app-server answers `account/rateLimits/read`, and Claude Code
 * prints `/usage` headless without a model turn. Neither costs tokens, and the CLI keeps its
 * login to itself: nothing here opens a credential file, reads a token or calls a provider.
 *
 * Both take seconds, so readings are cached per provider and refreshed in the background; a
 * failed read keeps the last good one rather than blanking the display.
 */
export interface LiveLimits {
  readonly windows: ProviderUsageWindow[]
  /** The subscription, as the provider names it: `Plus`, `Pro`, `Max`. */
  readonly plan: string | null
  readonly capturedAt: number
}

const READ_TIMEOUT_MS = 20_000
/**
 * An automatic read inside this reuses the last one; a manual refresh always reads again. Each
 * read starts a whole CLI (Claude Code alone is a few hundred MB and a couple of CPU-seconds), so
 * the status bar is not worth one more often, and on battery it waits longer still.
 */
export const COOLDOWN_MS = 10 * 60_000
export const BATTERY_COOLDOWN_MS = 30 * 60_000

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** What a CLI may see while it reports usage: where it is, where its login is, and no more. */
function cliEnv(env: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { PATH: path, NO_COLOR: '1', TERM: 'dumb' }
  for (const name of ['HOME', 'USER', 'LANG', 'TMPDIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
    const value = env[name]
    if (value !== undefined && value !== '') result[name] = value
  }
  return result
}

/** Runs a CLI to completion with a deadline; resolves its stdout, or rejects. */
function runOnce(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stdin: string | null,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const plan = launchPlan(binary, args)
    const child = spawn(plan.command, [...plan.args], {
      cwd: tmpdir(),
      env: { ...env, ...plan.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: DETACH_FOR_TREE_KILL,
      windowsHide: true,
    })
    runInBackground(child)
    let out = ''
    const timer = setTimeout(() => killTree(child, 'SIGKILL'), READ_TIMEOUT_MS)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (out.length < 1_000_000) out += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(`${binary} exited with ${String(code)}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin ?? undefined)
  })
}

async function readClaude(binary: string, env: NodeJS.ProcessEnv): Promise<LiveLimits | null> {
  const [usage, status] = await Promise.allSettled([
    runOnce(binary, ['-p', '--output-format', 'json'], env, '/usage'),
    runOnce(binary, ['auth', 'status', '--json'], env, null),
  ])
  if (usage.status !== 'fulfilled') return null
  const reply = record(JSON.parse(usage.value.trim().split('\n').at(-1) ?? 'null'))
  if (reply === null || reply.is_error === true || typeof reply.result !== 'string') return null
  const now = Date.now()
  const windows = claudeWindowsFromUsageText(reply.result, now)
  if (windows.length === 0) return null
  let plan: string | null = null
  if (status.status === 'fulfilled') {
    try {
      plan = planName(record(JSON.parse(status.value))?.subscriptionType)
    } catch {
      // The plan is a label; the windows stand without it.
    }
  }
  return { windows, plan, capturedAt: now }
}

/** One `account/rateLimits/read` over the app-server's JSON-RPC lines, then the server closes. */
function readCodex(binary: string, env: NodeJS.ProcessEnv): Promise<LiveLimits | null> {
  return new Promise((resolve) => {
    const plan = launchPlan(binary, ['app-server'])
    const child = spawn(plan.command, [...plan.args], {
      cwd: tmpdir(),
      env: { ...env, ...plan.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: DETACH_FOR_TREE_KILL,
      windowsHide: true,
    })
    runInBackground(child)
    let buffer = ''
    let settled = false
    const finish = (value: LiveLimits | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // The app-server starts helpers of its own; they go with it.
      killTree(child)
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), READ_TIMEOUT_MS)
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`)
    child.on('error', () => finish(null))
    child.on('close', () => finish(null))
    child.stdin.on('error', () => finish(null))
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      if (buffer.length > 4_000_000) return finish(null)
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        let message: Record<string, unknown> | null
        try {
          message = record(JSON.parse(line))
        } catch {
          continue
        }
        if (message?.id === 1) {
          send({ method: 'initialized' })
          send({ id: 2, method: 'account/rateLimits/read' })
        } else if (message?.id === 2) {
          const limits = codexLimitsFromRateLimits(message.result)
          finish(
            limits === null || limits.windows.length === 0
              ? null
              : { ...limits, capturedAt: Date.now() },
          )
        }
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'adamant-usage', version: '1' } },
    })
  })
}

const READERS = { claude: readClaude, codex: readCodex } as const
export type LiveLimitsProvider = keyof typeof READERS

const cache = new Map<
  LiveLimitsProvider,
  { reading: LiveLimits | null; at: number; pending: Promise<LiveLimits | null> | null }
>()

/**
 * The provider's live limits: the cached reading within the cooldown (unless `force`), else a
 * fresh read. A read that fails keeps the last good reading; only a provider never read
 * successfully answers null. `waitMs` bounds how long a caller waits for a read in flight
 * before taking what the cache has, so a slow CLI never holds up the status bar.
 */
export async function liveLimits(
  provider: LiveLimitsProvider,
  binary: string,
  env: NodeJS.ProcessEnv,
  path: string,
  options: { force?: boolean; waitMs?: number; cooldownMs?: number } = {},
): Promise<LiveLimits | null> {
  const entry = cache.get(provider) ?? { reading: null, at: 0, pending: null }
  cache.set(provider, entry)
  const fresh = Date.now() - entry.at < (options.cooldownMs ?? COOLDOWN_MS)
  if (entry.pending === null && (options.force === true || !fresh)) {
    entry.pending = READERS[provider](binary, cliEnv(env, path))
      .catch(() => null)
      .then((reading) => {
        if (reading !== null) entry.reading = reading
        entry.at = Date.now()
        entry.pending = null
        return entry.reading
      })
  }
  if (entry.pending === null) return entry.reading
  const waitMs = options.waitMs ?? READ_TIMEOUT_MS
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs).unref())
  const settled = await Promise.race([entry.pending, timeout])
  return settled ?? entry.reading
}
