import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { z } from 'zod'
import { findCli } from '../agent/providers/cli.ts'
import { DETACH_FOR_TREE_KILL, killTree, launchPlan } from '../shared/process.ts'
import { redactSessionText } from './session-redactor.ts'

const RpcId = z.union([z.string().max(256), z.number().safe()])
const Frame = z.object({
  id: RpcId.optional(),
  method: z.string().max(256).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
})
const MAX_FRAME_BYTES = 1024 * 1024
const MAX_QUEUED_EVENTS = 256

type Method =
  'initialize' | 'thread/start' | 'thread/resume' | 'turn/start' | 'turn/steer' | 'turn/interrupt'

export interface CodexProcessOptions {
  /** Trusted host configuration. Never accepted from the renderer or a model tool. */
  readonly executable?: string
  readonly args?: readonly string[]
  readonly env?: NodeJS.ProcessEnv
  readonly requestTimeoutMs?: number
  /** Unsandboxed turn, matching `codex exec` full access. Push, PR, and merge stay refused by policy. */
  readonly fullAccess?: boolean
}

export class UnsupportedCodexRequestError extends Error {}

/** One native session per process keeps interruption and provider failure isolated. */
export class CodexRpcProcess {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private sequence = 0
  private buffer = ''
  private queued = 0
  private events: Promise<void> = Promise.resolve()
  private failure: Error | undefined
  private exited: Promise<void>
  private hasExited = false
  private cleanup: Promise<void> | undefined
  private groupGone = false
  private timeoutMs: number

  private handlers: {
    notification(method: string, params: unknown): Promise<void>
    request(method: string, params: unknown): Promise<unknown>
    failure(error: Error): void
  }
  constructor(options: CodexProcessOptions, handlers: CodexRpcProcess['handlers']) {
    this.handlers = handlers
    this.timeoutMs = options.requestTimeoutMs ?? 30_000
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 60_000)
      throw new Error('Codex request timeout must be 1 to 60000 ms')
    const env = options.env ?? process.env
    const binary = options.executable ?? findCli('codex', env) ?? 'codex'
    const plan = launchPlan(binary, options.args ?? ['app-server'])
    this.child = spawn(plan.command, [...plan.args], {
      env: { ...env, ...plan.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      detached: DETACH_FOR_TREE_KILL,
      windowsHide: true,
    })
    this.exited = new Promise((resolve) => {
      this.child.once('close', () => {
        this.hasExited = true
        this.fail(new Error('Codex app-server exited'))
        resolve()
      })
    })
    this.child.once('error', () => this.fail(new Error('Could not start Codex app-server')))
    this.child.stdin.on('error', () => this.fail(new Error('Codex app-server input closed')))
    // Provider stderr can contain credentials or repository content; never relay it to clients.
    this.child.stderr.resume()
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.consume(chunk))
    this.child.stdout.on('error', () => this.fail(new Error('Codex app-server output failed')))
  }

  async initialize() {
    await this.request('initialize', {
      clientInfo: { name: 'adamant', title: 'Adamant', version: '0.1.0' },
      capabilities: { experimentalApi: false },
    })
    this.write({ method: 'initialized', params: {} })
  }

  request(method: Method, params: unknown): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.pending.size >= 16) return Promise.reject(new Error('Codex request limit reached'))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A lost response may mean the turn started. Stop this session instead of retrying it.
        this.fail(new Error(`Codex ${method} response timed out`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.write({ id, method, params })
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error('Codex request failed'))
      }
    })
  }

  private write(frame: unknown) {
    if (this.failure) throw this.failure
    const line = JSON.stringify(frame)
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new Error('Codex request exceeds limit')
    this.child.stdin.write(`${line}\n`)
  }

  private consume(chunk: string) {
    if (this.failure) return
    this.buffer += chunk
    for (;;) {
      const end = this.buffer.indexOf('\n')
      if (end === -1) break
      const line = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
        this.fail(new Error('Codex frame exceeds limit'))
        return
      }
      if (line.trim()) {
        try {
          this.dispatch(Frame.parse(JSON.parse(line)))
        } catch {
          this.fail(new Error('Invalid Codex protocol frame'))
          return
        }
      }
      if (this.failure) return
    }
    if (Buffer.byteLength(this.buffer) > MAX_FRAME_BYTES)
      this.fail(new Error('Codex frame exceeds limit'))
  }

  private dispatch(frame: z.infer<typeof Frame>) {
    if (frame.method) {
      if (++this.queued > MAX_QUEUED_EVENTS) {
        this.fail(new Error('Codex event backlog exceeds limit'))
        return
      }
      const { id, method, params } = frame
      // Responses bypass this queue: an approval handler can await another RPC without deadlock.
      this.events = this.events
        .then(async () => {
          if (this.failure) return
          if (id === undefined) await this.handlers.notification(method, params)
          else {
            try {
              const result = await this.handlers.request(method, params)
              if (!this.failure) this.write({ id, result })
            } catch (error) {
              if (!(error instanceof UnsupportedCodexRequestError)) throw error
              if (!this.failure)
                this.write({ id, error: { code: -32601, message: 'Unsupported Codex request' } })
            }
          }
        })
        .catch(() => this.fail(new Error('Codex event handler failed')))
        .finally(() => {
          this.queued--
        })
      return
    }
    if (typeof frame.id !== 'number') throw new Error('Invalid Codex response ID')
    if (!frame.error && !('result' in frame)) throw new Error('Missing Codex response result')
    const pending = this.pending.get(frame.id)
    if (!pending) return
    this.pending.delete(frame.id)
    clearTimeout(pending.timer)
    if (frame.error)
      pending.reject(new Error(redactSessionText(frame.error.message).slice(0, 2000)))
    else if ('result' in frame) pending.resolve(frame.result)
    else throw new Error('Missing Codex response result')
  }

  private groupExists(): boolean {
    if (process.platform === 'win32') return !this.hasExited
    if (this.groupGone || !this.child.pid) return false
    try {
      process.kill(-this.child.pid, 0)
      return true
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
        // Once the owned group is gone, never act on this numeric ID again.
        this.groupGone = true
        return false
      }
      return true
    }
  }

  private signal(signal: NodeJS.Signals) {
    try {
      if (process.platform !== 'win32' && this.child.pid && this.groupExists())
        process.kill(-this.child.pid, signal)
      else if (!this.hasExited) this.child.kill(signal)
    } catch {
      // The process may exit between the lifecycle event and this signal.
    }
  }

  private shutdown(): Promise<void> {
    if (this.cleanup) return this.cleanup
    if (process.platform === 'win32' && !this.hasExited) {
      // A shim can own a launcher and the app-server underneath it. Stop the tree while its root exists.
      this.cleanup = killTree(this.child).then(() => this.waitForExit())
    } else {
      this.signal('SIGTERM')
      this.cleanup = this.waitForExit()
    }
    void this.cleanup.catch(() => {})
    return this.cleanup
  }

  private waitForExit(): Promise<void> {
    const startedAt = Date.now()
    return new Promise((resolve, reject) => {
      const poll = setInterval(() => {
        const alive = this.groupExists()
        if (this.hasExited && !alive) {
          clearInterval(poll)
          resolve()
        } else if (Date.now() - startedAt >= 2000) {
          clearInterval(poll)
          reject(new Error('Codex process cleanup did not complete'))
        } else if (Date.now() - startedAt >= 1000) {
          this.signal('SIGKILL')
        }
      }, 25)
    })
  }

  private fail(error: Error) {
    if (this.failure) return
    this.failure = error
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    this.handlers.failure(error)
    void this.shutdown()
  }

  async close() {
    this.fail(new Error('Codex session closed'))
    await Promise.all([this.exited, this.shutdown()])
  }
}
