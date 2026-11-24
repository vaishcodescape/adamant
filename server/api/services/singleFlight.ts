/**
 * Shares one running call among identical callers. A second caller with the same key, arriving
 * before the first finishes, gets the first's answer instead of starting the work again. The key
 * is forgotten when the work ends, so nothing is cached afterwards.
 *
 * It keeps a client that asks again and again (a reconnecting app, two windows) from multiplying
 * the same database reads while the first is still running.
 */
export function createSingleFlight() {
  const running = new Map<string, Promise<unknown>>()
  return function once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const shared = running.get(key)
    if (shared) return shared as Promise<T>
    const started = work().finally(() => running.delete(key))
    running.set(key, started)
    return started
  }
}
