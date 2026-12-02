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
  /** Rejects whatever `ready` currently waits on: this attempt, or the restart delay. */
  private abandonRestart: ((error?: Error) => void) | undefined

  private directory: string
  private controlEnv: Record<string, string>

  // Plain fields, not parameter properties, so Node's type stripping can load this file in tests.
  constructor(directory: string, controlEnv: Record<string, string> = {}) {
    this.directory = directory
    this.controlEnv = controlEnv
    this.launch()
  }

  private rejectPending(message: string) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer)
      reject(new Error(message))
    }
    this.pending.clear()
  }

  private launch() {
    this.startedAt = Date.now()
    let startupFailed = false
    let failedReason: string | undefined
    let settled = false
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
        // Kill only. Rejecting here would fail prompts that can still ride the next attempt.
        failedReason = 'Repository host startup timed out'
        child.kill()
      }, 30_000)
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(bootTimer)
        if (error === undefined) resolve()
        else reject(error)
      }
      // Stop while this attempt is current. A restart delay replaces the callback.
      this.abandonRestart = (error) => finish(error ?? new Error('Repository host is stopping'))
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
          finish()
          return
        }
        if (response.fatal === true) {
          // A late fatal from the process we already replaced must not kill the new one.
          if (this.child !== undefined && this.child !== child) return
          startupFailed = true
          const reason =
            typeof response.error === 'string' && response.error.length > 0
              ? response.error
              : 'Repository host startup failed'
          failedReason = reason
          // process.exit can deliver this after `exit` already queued a restart.
          clearTimeout(this.restartTimer)
          this.restarts = MAX_RESTARTS
          const failure = new Error(reason)
          const abandon = this.abandonRestart
          this.abandonRestart = undefined
          this.rejectPending(reason)
          const wasReady = settled
          abandon?.(failure)
          finish(failure)
          if (wasReady) {
            // Ready already resolved, so later prompts would otherwise pass it and find no child.
            const dead = Promise.reject(failure)
            void dead.catch(() => undefined)
            this.ready = dead
          }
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
        if (this.child === child) this.child = undefined
        this.rejectPending(
          this.stopped
            ? 'Repository host is stopping'
            : startupFailed
              ? (failedReason ?? 'Repository host is unavailable')
              : 'Repository host restarted; retry the request',
        )
        if (this.stopped) {
          finish(new Error('Repository host is stopping'))
          return
        }
        // Swap ready before yielding. A request that arrives before the restart is decided
        // would otherwise see the old resolved promise and no child.
        const gate: { resolve: () => void; reject: (error: Error) => void } = {
          resolve: () => undefined,
          reject: () => undefined,
        }
        const restarted = new Promise<void>((resolveRestart, rejectRestart) => {
          gate.resolve = resolveRestart
          gate.reject = rejectRestart
        })
        this.abandonRestart = (error) =>
          gate.reject(error ?? new Error('Repository host is stopping'))
        this.ready = restarted
        void restarted.catch(() => undefined)
        if (!settled) {
          void restarted.then(
            () => finish(),
            (error: unknown) =>
              finish(error instanceof Error ? error : new Error('Repository host exited')),
          )
        }
        // A fatal message can still be in the queue behind this exit. Deciding synchronously
        // would restart a permanent failure.
        this.restartTimer = setTimeout(() => {
          if (this.stopped) {
            gate.reject(new Error('Repository host is stopping'))
            return
          }
          if (startupFailed) {
            gate.reject(new Error(failedReason ?? 'Repository host startup failed'))
            return
          }
          // A host that ran a while before failing is a new failure, not part of a crash loop.
          if (Date.now() - this.startedAt > STABLE_MS) this.restarts = 0
          if (this.restarts >= MAX_RESTARTS) {
            gate.reject(new Error(failedReason ?? 'Repository host exited'))
            return
          }
          this.restarts += 1
          const attempt = this.restarts
          this.restartTimer = setTimeout(() => {
            if (this.stopped || startupFailed) {
              gate.reject(
                new Error(
                  this.stopped
                    ? 'Repository host is stopping'
                    : (failedReason ?? 'Repository host startup failed'),
                ),
              )
              return
            }
            this.launch()
            this.ready.then(
              () => gate.resolve(),
              (error: unknown) =>
                gate.reject(error instanceof Error ? error : new Error('Repository host exited')),
            )
          }, 500 * attempt)
        }, 0)
      })
    })
    this.ready = booted
    void booted.catch(() => undefined)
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
    // A crash swaps `ready` for the next attempt. Keep waiting; the attempt we
    // woke up on has already exited and its child is gone.
    let ready = this.ready
    await ready
    while (this.ready !== ready) {
      if (this.stopped) throw new Error('Repository host is stopping')
      ready = this.ready
      await ready
    }
    if (this.stopped) throw new Error('Repository host is stopping')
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
