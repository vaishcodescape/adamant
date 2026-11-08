export interface HealthCheckOptions {
  readonly cacheMs?: number
  readonly timeoutMs?: number
  readonly now?: () => number
}

/**
 * Whether the database answers. `/health` is open to anyone, so one answer
 * serves every caller for a few seconds and a flood of probes cannot become a
 * flood of queries. A hung database counts as down once the timeout passes.
 */
export function createHealthCheck(
  ping: () => Promise<unknown>,
  options: HealthCheckOptions = {},
): () => Promise<boolean> {
  const cacheMs = options.cacheMs ?? 5_000
  const timeoutMs = options.timeoutMs ?? 2_000
  const now = options.now ?? Date.now
  let last: { at: number; healthy: Promise<boolean> } | null = null

  async function probe(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs)
    })
    try {
      return await Promise.race([
        ping().then(
          () => true,
          () => false,
        ),
        timedOut,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  return () => {
    const at = now()
    if (!last || at - last.at >= cacheMs) last = { at, healthy: probe() }
    return last.healthy
  }
}
