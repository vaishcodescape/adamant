import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { z } from 'zod'
import { DETACH_FOR_TREE_KILL, killTree, launchPlan, runInBackground } from '../shared/process.ts'

const NAME = /^[a-z][a-z0-9_-]{0,63}$/
const MAX_TOOLS = 8
const MAX_IO = 24_000
const MAX_BUFFER = 1024 * 1024
const CALL_TIMEOUT_MS = 30_000

export interface RunningTool {
  call(input: string, signal: AbortSignal): Promise<string>
  close(): Promise<void>
}

export interface ToolFactory {
  readonly name: string
  readonly description: string
  start(signal: AbortSignal): Promise<RunningTool>
}

const Reply = z.object({
  id: z.number().int(),
  output: z.string().optional(),
  error: z.string().optional(),
})

/**
 * Tools the host registered for one task. The model picks a name, and this starts that process,
 * forwards one call at a time, and closes it. A name the host did not register fails closed.
 * The command itself is never taken from the model.
 */
export class ToolSession {
  private factories: ReadonlyMap<string, ToolFactory>
  private running = new Map<string, RunningTool>()

  constructor(factories: readonly ToolFactory[]) {
    if (factories.length > MAX_TOOLS)
      throw new Error(`At most ${MAX_TOOLS} tools can be registered`)
    const entries = new Map<string, ToolFactory>()
    for (const factory of factories) {
      if (!NAME.test(factory.name)) throw new Error(`Invalid tool name: ${factory.name}`)
      if (entries.has(factory.name)) throw new Error(`Duplicate tool: ${factory.name}`)
      entries.set(factory.name, factory)
    }
    this.factories = entries
  }

  list(): { name: string; description: string; running: boolean }[] {
    return [...this.factories.values()].map((factory) => ({
      name: factory.name,
      description: factory.description,
      running: this.running.has(factory.name),
    }))
  }

  async start(name: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    const factory = this.factories.get(name)
    if (!factory) throw new Error(`Tool ${name} is not available`)
    if (this.running.has(name)) return 'already running'
    const tool = await factory.start(signal)
    if (signal.aborted) {
      await tool.close()
      throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
    }
    this.running.set(name, tool)
    return 'started'
  }

  async call(name: string, input: string, signal: AbortSignal): Promise<string> {
    if (!this.factories.has(name)) throw new Error(`Tool ${name} is not available`)
    const tool = this.running.get(name)
    if (!tool) throw new Error(`Tool ${name} is not running. Start it before using it.`)
    if (input.length > MAX_IO) throw new Error('Tool input exceeds budget')
    return (await tool.call(input, signal)).slice(0, MAX_IO)
  }

  async close(name: string): Promise<string> {
    if (!this.factories.has(name)) throw new Error(`Tool ${name} is not available`)
    const tool = this.running.get(name)
    if (!tool) return 'already closed'
    this.running.delete(name)
    await tool.close()
    return 'closed'
  }

  async closeAll(): Promise<void> {
    const tools = [...this.running.values()]
    this.running.clear()
    await Promise.all(tools.map((tool) => tool.close()))
  }
}

function toolEnvironment(extra: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SystemRoot', 'USERPROFILE']) {
    const value = process.env[name]
    if (value !== undefined && value !== '') env[name] = value
  }
  if (extra) {
    for (const [name, value] of Object.entries(extra)) {
      if (value !== undefined) env[name] = value
    }
  }
  return env
}

function killGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): Promise<void> {
  return killTree(child, signal)
}

/** Whether process group `pid` has no members left, polled for up to `withinMs`. */
async function groupGone(pid: number, withinMs: number): Promise<boolean> {
  const deadline = Date.now() + withinMs
  for (;;) {
    try {
      process.kill(-pid, 0)
    } catch {
      return true
    }
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

class StdioTool implements RunningTool {
  private name: string
  private child: ChildProcessWithoutNullStreams
  private sequence = 0
  private buffer = ''
  private exited = false
  private closed = false
  private tail: Promise<void> = Promise.resolve()
  private pending = new Map<number, (error: Error | undefined, output?: string) => void>()
  private done: Promise<void>

  constructor(name: string, child: ChildProcessWithoutNullStreams) {
    this.name = name
    this.child = child
    this.done = new Promise((resolve) => {
      this.child.once('close', () => {
        this.exited = true
        for (const finish of this.pending.values()) finish(new Error(`Tool ${name} has exited`))
        this.pending.clear()
        resolve()
      })
    })
    this.child.stderr.resume()
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.consume(chunk))
    this.child.stdout.on('error', () => this.fail(new Error(`Tool ${name} output failed`)))
    this.child.stdin.on('error', () => this.fail(new Error(`Tool ${name} has exited`)))
  }

  call(input: string, signal: AbortSignal): Promise<string> {
    const run = this.tail.then(() => this.callNow(input, signal))
    this.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    // On Windows this is `taskkill /T /F`, which ends the helpers with the tool, and only while
    // the tool is alive to find them through.
    const stopping = killGroup(this.child, 'SIGTERM')
    const escalate = setTimeout(() => void killGroup(this.child, 'SIGKILL'), 1_000)
    await Promise.race([this.done, new Promise((resolve) => setTimeout(resolve, 3_000))])
    clearTimeout(escalate)
    if (!this.exited) await killGroup(this.child, 'SIGKILL')
    // The tool exiting does not mean its helpers have: they get the signal too, but may still be
    // going down. Closed means the whole group is gone, so wait for that, then force it.
    const pid = this.child.pid
    if (process.platform === 'win32') {
      // Returned once the tool exited, while taskkill was still ending its helpers, so a caller
      // removing the tool's folder met them still in it (EBUSY).
      await stopping
      return
    }
    if (pid === undefined) return
    if (await groupGone(pid, 2_000)) return
    killGroup(this.child, 'SIGKILL')
    await groupGone(pid, 1_000)
  }

  private callNow(input: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    if (this.exited) return Promise.reject(new Error(`Tool ${this.name} has exited`))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error: Error | undefined, output?: string) => {
        if (settled) return
        settled = true
        this.pending.delete(id)
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(output ?? '')
      }
      const onAbort = () =>
        finish(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
      const timer = setTimeout(
        () => finish(new Error(`Tool ${this.name} timed out`)),
        CALL_TIMEOUT_MS,
      )
      timer.unref()
      signal.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, finish)
      this.child.stdin.write(`${JSON.stringify({ id, input })}\n`, (error) => {
        if (error) finish(new Error(`Tool ${this.name} has exited`))
      })
    })
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > MAX_BUFFER) {
      this.buffer = ''
      this.fail(new Error(`Tool ${this.name} output exceeds budget`))
      return
    }
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      this.dispatch(line)
      newline = this.buffer.indexOf('\n')
    }
  }

  private dispatch(line: string): void {
    if (line.trim() === '') return
    let parsed: z.infer<typeof Reply>
    try {
      const reply = Reply.safeParse(JSON.parse(line) as unknown)
      if (!reply.success) throw new Error('unreadable')
      parsed = reply.data
    } catch {
      this.fail(new Error(`Tool ${this.name} sent an unreadable reply`))
      return
    }
    const finish = this.pending.get(parsed.id)
    if (!finish) return
    if (parsed.error !== undefined) finish(new Error(parsed.error.slice(0, 2_000)))
    else finish(undefined, parsed.output ?? '')
  }

  private fail(error: Error): void {
    for (const finish of this.pending.values()) finish(error)
    this.pending.clear()
    void this.close()
  }
}

function started(child: ChildProcessWithoutNullStreams, signal: AbortSignal): Promise<void> {
  // pid is set before spawn() returns. The spawn event can already have fired by the
  // time a listener is attached, and waiting for it then never resolves.
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    if (!signal.aborted) return Promise.resolve()
    killGroup(child, 'SIGKILL')
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Tool failed to start')), 10_000)
    const fail = (error: Error) => {
      cleanup()
      killGroup(child, 'SIGKILL')
      reject(error)
    }
    const onError = () => fail(new Error('Tool failed to start'))
    const onSpawn = () => {
      cleanup()
      if (signal.aborted) {
        killGroup(child, 'SIGKILL')
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
        return
      }
      resolve()
    }
    const onAbort = () =>
      fail(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    const cleanup = () => {
      clearTimeout(timer)
      child.off('error', onError)
      child.off('spawn', onSpawn)
      signal.removeEventListener('abort', onAbort)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

/**
 * A long-lived process the agent starts, calls, and closes. Each call is one JSON line on stdin
 * and one JSON line on stdout. The process group is killed on close, so helpers it spawned die too.
 */
export function stdioTool(spec: {
  name: string
  description: string
  command: string
  args?: readonly string[]
  cwd: string
  env?: NodeJS.ProcessEnv
}): ToolFactory {
  return {
    name: spec.name,
    description: spec.description,
    async start(signal) {
      signal.throwIfAborted()
      const plan = launchPlan(spec.command, spec.args ?? [])
      const child = spawn(plan.command, [...plan.args], {
        cwd: spec.cwd,
        env: { ...toolEnvironment(spec.env), ...plan.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: DETACH_FOR_TREE_KILL,
        shell: false,
        windowsHide: true,
      })
      runInBackground(child)
      const running = new StdioTool(spec.name, child)
      try {
        await started(child, signal)
      } catch (error) {
        await running.close()
        throw error
      }
      return running
    },
  }
}
