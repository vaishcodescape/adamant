/**
 * Runs `work` over `items` with at most `limit` calls in flight and returns the results in the
 * order of `items`, whatever order the calls finish in. A slow item holds only its own lane:
 * the others keep taking the next item, unlike fixed batches, where one slow call holds the
 * whole batch.
 *
 * When a call throws, no further items are started, the calls already running are awaited (so
 * nothing is left running unobserved), and the first error is thrown.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  const state: { next: number; failed: boolean; error: unknown } = {
    next: 0,
    failed: false,
    error: undefined,
  }
  const lanes = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 1, items.length))
  const lane = async (): Promise<void> => {
    while (!state.failed && state.next < items.length) {
      const index = state.next
      state.next += 1
      try {
        results[index] = await work(items[index] as T, index)
      } catch (error) {
        if (!state.failed) {
          state.failed = true
          state.error = error
        }
        return
      }
    }
  }
  await Promise.all(Array.from({ length: lanes }, lane))
  if (state.failed) throw state.error
  return results
}
