/**
 * Regression tests for the LocalHostClient startup-error propagation fix.
 *
 * LocalHostClient wraps an Electron UtilityProcess, so we cannot import and
 * instantiate it directly in a plain Node test. Instead, these tests exercise
 * the SAME message-dispatch logic by running a minimal in-process simulation
 * that mirrors exactly what local-host-client.ts does for the boot sequence.
 *
 * Tests verify:
 *  1. A { fatal: true, error } message rejects the boot promise with the
 *     error text — not the generic "Repository host exited".
 *  2. A { fatal: true } message WITHOUT an error field rejects with the
 *     fallback "Repository host startup failed" message.
 *  3. A { ready: true } message resolves the boot promise normally.
 *  4. A startup-failed host (fatal signal received) does NOT trigger a retry:
 *     the restart budget is exhausted immediately so the same bad configuration
 *     is not tried again.
 *  5. The exit event alone (no prior fatal message) keeps producing the
 *     "Repository host exited" error for unexpected crashes.
 *  6. In-flight pending requests are rejected when the host exits.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'

// ---------------------------------------------------------------------------
// Minimal simulation of the UtilityProcess + LocalHostClient boot logic.
// This mirrors what local-host-client.ts does inside `launch()`, without
// requiring Electron, so the same invariants can be tested in CI.
// ---------------------------------------------------------------------------

const MAX_RESTARTS = 3

/** Simulated pending IPC request (mirrors `this.pending` in LocalHostClient). */
interface PendingRequest {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Returns a promise that resolves when the simulated host boots, and a
 * `fakeChild` EventEmitter you can use to drive messages and exit events.
 */
function simulateBoot(opts: { pending: Map<string, PendingRequest>; onRestart?: () => void }): {
  booted: Promise<void>
  child: EventEmitter
  getRestarts: () => number
} {
  let restarts = 0
  let startupFailed = false
  const child = new EventEmitter()

  const booted = new Promise<void>((resolve, reject) => {
    const bootTimer = setTimeout(() => {
      reject(new Error('Repository host startup timed out'))
    }, 30_000)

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
      const pending = opts.pending.get(response.id)
      if (!pending) return
      opts.pending.delete(response.id)
      clearTimeout(pending.timer)
      if (typeof response.error === 'string') pending.reject(new Error(response.error))
      else pending.resolve(response.result)
    })

    child.once('exit', () => {
      clearTimeout(bootTimer)
      reject(new Error('Repository host exited'))
      // A startup failure is a permanent condition — exhaust the restart budget.
      if (startupFailed) restarts = MAX_RESTARTS
      if (restarts++ < MAX_RESTARTS) {
        opts.onRestart?.()
      }
      for (const { reject: fail, timer } of opts.pending.values()) {
        clearTimeout(timer)
        fail(new Error('Repository host restarted; retry the request'))
      }
      opts.pending.clear()
    })
  })

  return { booted, child, getRestarts: () => restarts }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LocalHostClient boot message handling', () => {
  it('propagates the error message from a fatal startup failure', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    child.emit('message', {
      fatal: true,
      error: 'NEON_DATABASE_URL is required; run Neon setup and db:migrate first',
    })
    child.emit('exit')

    await assert.rejects(booted, {
      message: 'NEON_DATABASE_URL is required; run Neon setup and db:migrate first',
    })
  })

  it('uses the fallback message when fatal signal carries no error field', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    child.emit('message', { fatal: true })
    child.emit('exit')

    await assert.rejects(booted, { message: 'Repository host startup failed' })
  })

  it('uses the fallback message when fatal signal carries an empty error string', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    child.emit('message', { fatal: true, error: '' })
    child.emit('exit')

    await assert.rejects(booted, { message: 'Repository host startup failed' })
  })

  it('resolves when the host sends ready', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    child.emit('message', { ready: true })

    await assert.doesNotReject(booted)
  })

  it('produces "Repository host exited" for an unexpected exit with no prior fatal message', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    // No fatal message — just the process dying unexpectedly.
    child.emit('exit')

    await assert.rejects(booted, { message: 'Repository host exited' })
  })

  it('exhausts the restart budget immediately on a fatal startup failure', async () => {
    const pending = new Map<string, PendingRequest>()
    let restartCount = 0
    const { booted, child, getRestarts } = simulateBoot({
      pending,
      onRestart: () => restartCount++,
    })
    // Suppress the unhandled rejection on `booted` — the focus of this test is restart behaviour.
    booted.catch(() => undefined)

    child.emit('message', {
      fatal: true,
      error: 'NEON_DATABASE_URL is required; run Neon setup and db:migrate first',
    })
    child.emit('exit')

    // The restart budget should be exhausted after a startup failure:
    // onRestart must NOT be called, since `restarts` was set to MAX_RESTARTS
    // before the `restarts++ < MAX_RESTARTS` check.
    assert.equal(restartCount, 0, 'must not schedule a restart after a startup failure')
    assert.ok(
      getRestarts() >= MAX_RESTARTS,
      'restart counter must be at or above MAX_RESTARTS after startup failure',
    )
  })

  it('still allows a restart on an unexpected crash (no fatal message)', async () => {
    const pending = new Map<string, PendingRequest>()
    let restartCount = 0
    const { booted, child, getRestarts } = simulateBoot({
      pending,
      onRestart: () => restartCount++,
    })
    // Suppress the unhandled rejection on `booted` — the focus of this test is restart behaviour.
    booted.catch(() => undefined)

    // Plain exit without a fatal message — a runtime crash, not a config failure.
    child.emit('exit')

    assert.equal(restartCount, 1, 'must schedule one restart for an unexpected crash')
    assert.ok(getRestarts() < MAX_RESTARTS, 'restart counter must be below MAX_RESTARTS')
  })

  it('rejects pending in-flight requests when the host exits', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })
    // Suppress the unhandled rejection on `booted` — the focus of this test is in-flight requests.
    booted.catch(() => undefined)

    // Simulate an in-flight IPC request that was not yet answered.
    const inflight = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 5000)
      pending.set('req-1', { resolve, reject, timer })
    })

    child.emit('message', { fatal: true, error: 'DB connection failed' })
    child.emit('exit')

    await assert.rejects(inflight, { message: 'Repository host restarted; retry the request' })
  })

  it('the fatal message is ignored after the host has already booted (no double-reject)', async () => {
    const pending = new Map<string, PendingRequest>()
    const { booted, child } = simulateBoot({ pending })

    // Host boots successfully first.
    child.emit('message', { ready: true })
    await booted // resolves

    // A fatal message after boot (should be a no-op on the already-resolved promise).
    // No assertion needed — the test just must not throw.
    child.emit('message', { fatal: true, error: 'late fatal' })
  })
})
