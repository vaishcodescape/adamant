import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { utilityProcess, type UtilityProcess } from 'electron'
import { runInBackground } from '../../../../server/shared/process.ts'

/**
 * A fork replaces the environment, so the child keeps the app's and gains the tool server. A
 * Cursor key the app inherited is left out: Cursor runs only on the one set in Providers.
 */
function hostEnvironment(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && name !== 'CURSOR_API_KEY') env[name] = value
  }
  return { ...env, ...extra }
}

const STABLE_MS = 60_000
const MAX_RESTARTS = 3

/** The UI process never executes model calls or opens the database. */
export class LocalHostClient {
  private child: UtilityProcess | undefined
  private pending = new Map<
    string,
    {
      resolve: (result: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private ready: Promise<void> = Promise.resolve()
  private stopped = false
  private restarts = 0
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  /** When the running host came up, so a long-lived one does not use up the restart budget. */
  private startedAt = 0
  private abandonRestart: (() => void) | undefined

  private directory: string
  private controlEnv: Record<string, string>

  // Plain fields, not parameter properties, so Node's type stripping can load this file in tests.
  constructor(directory: string, controlEnv: Record<string, string> = {}) {
    this.directory = directory
    this.controlEnv = controlEnv
    this.launch()
  }

  private launch() {
    this.startedAt = Date.now()
    const booted = new Promise<void>((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, 'local-host.js'), [this.directory], {
        serviceName: 'Adamant Repository Host',
        stdio: 'ignore',
        env: hostEnvironment(this.controlEnv),
      })
      this.child = child
      // Agent work, not the window: below normal priority, which the CLIs it starts inherit.
      child.once('spawn', () => runInBackground(child))
      const bootTimer = setTimeout(() => {
        reject(new Error('Repository host startup timed out'))
        child.kill()
      }, 30_000)
      // Set when the host sends a fatal signal before exiting, so the exit handler does not
      // consume a restart slot on a permanent configuration failure (e.g. missing database URL).
      let startupFailed = false
      child.on('message', (value: unknown) => {
        if (!value || typeof value !== 'object') return
        const response = value as {
          ready?: unknown
          fatal?: unknown
          error?: unknown
          id?: unknown
          result?: unknown
        }
        if (response.ready === true) {
          clearTimeout(bootTimer)
          resolve()
          return
        }
        if (response.fatal === true) {
          clearTimeout(bootTimer)
          startupFailed = true
          const reason =
            typeof response.error === 'string' && response.error.length > 0
              ? response.error
              : 'Repository host startup failed'
          reject(new Error(reason))
          return
        }
        if (typeof response.id !== 'string') return
        const pending = this.pending.get(response.id)
        if (!pending) return
        this.pending.delete(response.id)
        clearTimeout(pending.timer)
        if (typeof response.error === 'string') pending.reject(new Error(response.error))
        else pending.resolve(response.result)
      })
      child.once('exit', () => {
        clearTimeout(bootTimer)
        reject(new Error('Repository host exited'))
        this.child = undefined
        // A host that ran a while before failing is a new failure, not part of a crash loop.
        if (Date.now() - this.startedAt > STABLE_MS) this.restarts = 0
        for (const { reject: fail, timer } of this.pending.values()) {
          clearTimeout(timer)
          fail(new Error('Repository host restarted; retry the request'))
        }
        this.pending.clear()
        // A startup failure (e.g. misconfigured database URL) is a permanent condition: retrying
        // the same configuration would only fail again, so exhaust the restart budget immediately.
        if (startupFailed) this.restarts = MAX_RESTARTS
        if (!this.stopped && this.restarts++ < MAX_RESTARTS) {
          // Requests made while it restarts wait for the new host instead of failing on the old.
          this.ready = new Promise<void>((resolve, reject) => {
            this.abandonRestart = () => reject(new Error('Repository host is stopping'))
            this.restartTimer = setTimeout(() => {
              this.launch()
              this.ready.then(resolve, reject)
            }, 500 * this.restarts)
          })
          void this.ready.catch(() => {})
        }
      })
    })
    this.ready = booted
    void booted.catch(() => {})
  }

  /**
   * Credentials the host's runs use, changed while it runs: the next run picks them up, and a
   * restarted host starts with them. Null removes one.
   */
  setEnv(values: Record<string, string | null>): void {
    const next = { ...this.controlEnv }
    for (const [name, value] of Object.entries(values)) {
      if (value === null) delete next[name]
      else next[name] = value
    }
    this.controlEnv = next
    // A host still starting listens only once it is ready.
    void this.ready.then(
      () => this.child?.postMessage({ env: values }),
      () => undefined,
    )
  }

  async request(request: unknown): Promise<unknown> {
    if (this.stopped) throw new Error('Repository host is stopping')
    await this.ready
    const child = this.child
    if (!child) throw new Error('Repository host is unavailable')
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Repository host request timed out'))
      }, 60_000)
      this.pending.set(id, { resolve, reject, timer })
      child.postMessage({ id, request })
    })
  }

  async stop() {
    this.stopped = true
    clearTimeout(this.restartTimer)
    this.abandonRestart?.()
    const child = this.child
    if (!child) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill()
        resolve()
      }, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.postMessage({ stop: true })
    })
  }
}
