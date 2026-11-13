// Pure rules for how the app treats the machine it runs on: when it holds the computer awake,
// and when a renderer's memory is worth a warning. Nothing here calls Electron, so the decisions
// can be tested with plain values; performance.ts and sleep-blocker.ts apply them.

/** The slice of Electron's `powerSaveBlocker` the blocker drives. */
export interface PowerSaveBlockerApi {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): void
  isStarted(id: number): boolean
}

/**
 * One OS power assertion shared by every window: IOPMAssertion on macOS, SetThreadExecutionState
 * on Windows, the freedesktop inhibit on Linux. `prevent-app-suspension` keeps the machine awake
 * and still lets the display sleep. Each window states what it wants, keyed by its WebContents
 * id; the assertion is held while any window wants it, and a window that goes away (closed, or
 * its renderer gone) is dropped, since a dead renderer can never send its own `false`.
 *
 * On macOS this prevents idle sleep only; closing the lid sleeps the machine regardless.
 */
export function createSleepBlocker(
  power: PowerSaveBlockerApi,
  log: (message: string) => void = () => {},
) {
  const wanting = new Set<number>()
  let id: number | null = null
  const reconcile = (): void => {
    if (wanting.size > 0) {
      if (id !== null && power.isStarted(id)) return
      id = power.start('prevent-app-suspension')
      log(`[power] holding the computer awake (${String(wanting.size)} window(s) running work)`)
      return
    }
    if (id === null) return
    if (power.isStarted(id)) power.stop(id)
    id = null
    log('[power] letting the computer sleep again')
  }
  return {
    set(owner: number, blocked: boolean): void {
      if (blocked) wanting.add(owner)
      else wanting.delete(owner)
      reconcile()
    },
    release(owner: number): void {
      if (wanting.delete(owner)) reconcile()
    },
    releaseAll(): void {
      wanting.clear()
      reconcile()
    },
    get held(): boolean {
      return id !== null
    },
  }
}

/** One renderer's memory as `app.getAppMetrics()` reports it, in kilobytes. */
export interface RendererMemory {
  readonly pid: number
  readonly workingSetKb: number
  readonly peakWorkingSetKb: number
}

/**
 * A renderer's working set past which it is worth a log line. The renderer's V8 old-space is
 * capped at 4 GB (`HEAP_LIMIT_MB`); a working set is the whole process's resident memory, not
 * the heap, so 3 GB is a proxy for nearing that cap rather than a heap reading.
 */
export const RENDERER_MEMORY_WARN_KB = 3 * 1024 * 1024
/** A renderer that stays high is said again at most this often, so it stays a signal. */
export const MEMORY_WARN_INTERVAL_MS = 60 * 60_000

/**
 * The renderers to warn about now, and the state to keep for next time. State for a renderer
 * that no longer exists is dropped, so it cannot grow across renderer churn.
 */
export function memoryWarnings(
  renderers: readonly RendererMemory[],
  lastWarnedAt: ReadonlyMap<number, number>,
  now: number,
): { warn: RendererMemory[]; next: Map<number, number> } {
  const next = new Map<number, number>()
  const warn: RendererMemory[] = []
  for (const renderer of renderers) {
    const last = lastWarnedAt.get(renderer.pid)
    if (last !== undefined) next.set(renderer.pid, last)
    if (renderer.workingSetKb < RENDERER_MEMORY_WARN_KB) continue
    if (last !== undefined && now - last < MEMORY_WARN_INTERVAL_MS) continue
    warn.push(renderer)
    next.set(renderer.pid, now)
  }
  return { warn, next }
}

/** Chromium subsystems the app never uses: off, they cost no memory or CPU sitting idle. */
export const UNUSED_CHROMIUM_FEATURES = [
  'Translate',
  'MediaRouter',
  'OptimizationHints',
  'OptimizationGuideModelDownloading',
  'InterestFeedContentSuggestions',
  'AutofillServerCommunication',
] as const

/** Chromium's HTTP and code disk cache grows to a share of free disk without a cap. */
export const DISK_CACHE_BYTES = 256 * 1024 * 1024
/** V8's old-space ceiling for the renderer and main; the default is closer to 2 GB. */
export const HEAP_LIMIT_MB = 4096

/** The saved GPU preference, from whatever the file held. Anything unreadable keeps it on. */
export function parseGpuPreference(raw: string | null): boolean {
  if (raw === null) return true
  try {
    const parsed: unknown = JSON.parse(raw)
    return !(
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { hardwareAcceleration?: unknown }).hardwareAcceleration === false
    )
  } catch {
    return true
  }
}
