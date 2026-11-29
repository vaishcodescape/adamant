/**
 * Keeps the app from piling requests onto a server that is slow or down.
 *
 * Three rules, applied to every call main makes to the API:
 *  - The same read asked for twice at once is sent once; both callers get the one answer.
 *  - Only a few requests are in flight at a time; the rest wait their turn.
 *  - After the server fails to answer (a timeout or no connection), reads fail at once for a
 *    short while, then are tried again. The wait doubles with each failure in a row, so a
 *    server that is down is asked rarely instead of by every poll and every window.
 */

export interface RequestGuardOptions {
  /** Requests in flight at once. */
  maxConcurrent?: number
  /** The wait after the first failure; doubles per failure in a row. */
  baseCooldownMs?: number
  maxCooldownMs?: number
  now?: () => number
}

export interface RequestGuard {
  /**
   * Runs `send`. A `key` makes it a read: it is shared with an identical read in flight and
   * fails fast during a cool-down. A null key (a write) is only held to the concurrency cap.
   */
  run<T>(
    key: string | null,
    send: () => Promise<T>,
    isOutage: (error: unknown) => boolean,
  ): Promise<T>
}

export function createRequestGuard(options: RequestGuardOptions = {}): RequestGuard {
  const maxConcurrent = options.maxConcurrent ?? 6
  const baseCooldownMs = options.baseCooldownMs ?? 2_000
  const maxCooldownMs = options.maxCooldownMs ?? 30_000
  const now = options.now ?? Date.now

  const inFlight = new Map<string, Promise<unknown>>()
  const waiting: Array<() => void> = []
  let active = 0
  let failures = 0
  let coolUntil = 0
  let lastOutage: unknown = null

  async function slot(): Promise<void> {
    if (active < maxConcurrent) {
      active++
      return
    }
    // The finishing request hands its slot straight to the next one in line.
    await new Promise<void>((resolve) => waiting.push(resolve))
  }

  function release(): void {
    const next = waiting.shift()
    if (next) next()
    else active--
  }

  async function attempt<T>(
    key: string | null,
    send: () => Promise<T>,
    isOutage: (e: unknown) => boolean,
  ): Promise<T> {
    await slot()
    // Another request can start a cooldown while this read waits for its slot.
    if (key !== null && now() < coolUntil && lastOutage !== null) {
      release()
      throw lastOutage
    }
    try {
      const result = await send()
      failures = 0
      coolUntil = 0
      return result
    } catch (error) {
      if (isOutage(error)) {
        failures++
        lastOutage = error
        coolUntil = now() + Math.min(maxCooldownMs, baseCooldownMs * 2 ** (failures - 1))
      } else {
        // The server answered, even if with an error: it is up.
        failures = 0
        coolUntil = 0
      }
      throw error
    } finally {
      release()
    }
  }

  return {
    run(key, send, isOutage) {
      if (key === null) return attempt(key, send, isOutage)
      const shared = inFlight.get(key)
      if (shared) return shared as Promise<never>
      if (now() < coolUntil && lastOutage !== null) return Promise.reject(lastOutage)
      const started = attempt(key, send, isOutage).finally(() => inFlight.delete(key))
      inFlight.set(key, started)
      return started
    },
  }
}
