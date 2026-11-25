import { type Db } from '../db/client.ts'
import {
  FencedWorkerError,
  HEARTBEAT_INTERVAL_MS,
  LEASE_TTL_MS,
  renewLease,
  type WorkerLeaseContext,
} from './runs.ts'

export const DEFAULT_HEARTBEAT_INTERVAL_MS = HEARTBEAT_INTERVAL_MS // 30s
export const DEFAULT_LEASE_TTL_MS = LEASE_TTL_MS // 120s
export const DEFAULT_MAX_FAILURE_WINDOW_MS = 90_000 // 90s
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [2_000, 4_000, 8_000]

export interface HeartbeatOptions {
  readonly intervalMs?: number
  readonly ttlMs?: number
  readonly maxFailureWindowMs?: number
  readonly retryDelaysMs?: readonly number[]
  readonly onFenced?: (error: Error) => void
  readonly now?: () => Date
  readonly sleep?: (ms: number) => Promise<void>
}

export interface HeartbeatHandle {
  readonly stop: () => Promise<void>
  readonly renewOnce: () => Promise<boolean>
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * Starts a recurring heartbeat loop that periodically extends the active worker's lease.
 * If the lease is lost or stolen, or if transient errors prevent renewal for >= 90s,
 * triggers abort on the provided AbortController with FencedWorkerError.
 */
export function startHeartbeat(
  db: Db,
  context: WorkerLeaseContext,
  abortController: AbortController,
  options?: HeartbeatOptions,
): HeartbeatHandle {
  const intervalMs = options?.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS
  const ttlMs = options?.ttlMs ?? DEFAULT_LEASE_TTL_MS
  const maxFailureWindowMs = options?.maxFailureWindowMs ?? DEFAULT_MAX_FAILURE_WINDOW_MS
  const retryDelaysMs = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  const getNow = options?.now ?? (() => new Date())
  const sleep = options?.sleep ?? defaultSleep

  let stopped = false
  let intervalTimer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<boolean> | null = null
  let firstFailureAt: Date | null = null

  async function performRenewal(): Promise<boolean> {
    if (stopped || abortController.signal.aborted) {
      return false
    }

    const now = getNow()

    // Retry loop for transient database errors
    let attempt = 0
    while (!stopped && !abortController.signal.aborted) {
      try {
        const renewed = await renewLease(db, context, { ttlMs, now: getNow() })
        if (!renewed) {
          // Lease was stolen, superseded, or expired
          stopped = true
          if (intervalTimer !== null) {
            clearInterval(intervalTimer)
            intervalTimer = null
          }
          const fencedError = new FencedWorkerError(
            `Worker ${context.workerId} lost active lease for run ${context.runId} during heartbeat renewal`,
          )
          abortController.abort(fencedError)
          options?.onFenced?.(fencedError)
          return false
        }

        // Successfully renewed
        firstFailureAt = null
        return true
      } catch (err: unknown) {
        if (stopped || abortController.signal.aborted) {
          return false
        }

        if (firstFailureAt === null) {
          firstFailureAt = now
        }

        const elapsedMs = getNow().getTime() - firstFailureAt.getTime()
        if (elapsedMs >= maxFailureWindowMs) {
          // Persistent error exceeded max failure window (90s)
          stopped = true
          if (intervalTimer !== null) {
            clearInterval(intervalTimer)
            intervalTimer = null
          }
          const errorMessage = err instanceof Error ? err.message : String(err)
          const windowError = new FencedWorkerError(
            `Worker ${context.workerId} heartbeat renewal failed for ${elapsedMs}ms (exceeded ${maxFailureWindowMs}ms window): ${errorMessage}`,
          )
          abortController.abort(windowError)
          options?.onFenced?.(windowError)
          return false
        }

        // Apply bounded exponential backoff
        const delayMs = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] ?? 2_000
        attempt += 1
        await sleep(delayMs)
      }
    }

    return false
  }

  function triggerRenewal(): void {
    if (stopped || abortController.signal.aborted) return
    if (inFlight !== null) return // Previous renewal still in progress

    inFlight = performRenewal()
      .catch(() => false)
      .finally(() => {
        inFlight = null
      })
  }

  intervalTimer = setInterval(triggerRenewal, intervalMs)
  intervalTimer.unref?.()

  return {
    async stop() {
      stopped = true
      if (intervalTimer !== null) {
        clearInterval(intervalTimer)
        intervalTimer = null
      }
      if (inFlight !== null) {
        await inFlight.catch(() => {})
      }
    },
    async renewOnce() {
      return performRenewal()
    },
  }
}
