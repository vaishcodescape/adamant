import { useEffect, useRef, useState } from 'react'
import { desktopBridge } from '@/lib/api/data-client'
import {
  EMPTY_SCAN_ACTIVITY,
  foldScanActivity,
  type ScanActivity,
} from '@/lib/performance/scan-activity'

/** Faster than the scan's own 4s poll: a step ticker that lags by seconds reads as frozen. */
const POLL_MS = 1500

interface Followed {
  readonly runId: string | null
  readonly activity: ScanActivity
}

/**
 * What each agent of a performance scan is doing, read from the scan's workflow events while it
 * runs. Each poll asks only for events after the last one seen. A failed read is skipped and
 * tried again on the next tick: this is a live view on top of the scan, and the scan's own status
 * keeps working without it.
 */
export function useScanActivity(runId: string | null, running: boolean): ScanActivity {
  // The ref is the poll loop's memory, so pausing and resuming the same scan (it stops being
  // `running` for a poll, or the panel re-renders) continues from the cursor instead of re-reading
  // every event. The state is what renders.
  const followed = useRef<Followed>({ runId: null, activity: EMPTY_SCAN_ACTIVITY })
  const [shown, setShown] = useState<Followed>({ runId: null, activity: EMPTY_SCAN_ACTIVITY })

  useEffect(() => {
    const bridge = desktopBridge()
    if (runId === null || !running || bridge === null) return
    // A new scan starts from nothing rather than showing the last one's steps.
    if (followed.current.runId !== runId) {
      followed.current = { runId, activity: EMPTY_SCAN_ACTIVITY }
    }
    let cancelled = false
    let timer: number | undefined
    const poll = async (): Promise<void> => {
      try {
        const snapshot = await bridge.getLocalWorkflow(runId, followed.current.activity.cursor)
        if (cancelled) return
        followed.current = {
          runId,
          activity: foldScanActivity(followed.current.activity, snapshot),
        }
        setShown(followed.current)
      } catch {
        // Read again on the next tick.
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [runId, running])

  return shown.runId === runId ? shown.activity : EMPTY_SCAN_ACTIVITY
}
