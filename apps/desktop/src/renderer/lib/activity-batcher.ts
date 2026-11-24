/**
 * Gathers the runs an activity burst names and refreshes them once.
 *
 * Connecting to the activity stream replays up to a thousand past events at once, and a busy
 * heal emits many. Refreshing the run list for each one sent hundreds of `runs:list` requests
 * in the same instant. Here every event only notes what changed; one flush, a moment after the
 * burst starts, refreshes the list and each named run a single time.
 */
export interface ActivityBatcher {
  /** Notes one event; `runId` is the run it names, if any. */
  note(runId: string | null): void
  /** Drops anything noted and not yet flushed. */
  cancel(): void
}

export function createActivityBatcher(
  flush: (runIds: ReadonlySet<string>) => void,
  delayMs = 750,
): ActivityBatcher {
  let timer: ReturnType<typeof setTimeout> | null = null
  let runIds = new Set<string>()
  return {
    note(runId) {
      if (runId !== null) runIds.add(runId)
      if (timer !== null) return
      timer = setTimeout(() => {
        const batch = runIds
        runIds = new Set()
        timer = null
        flush(batch)
      }, delayMs)
    },
    cancel() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      runIds = new Set()
    },
  }
}
