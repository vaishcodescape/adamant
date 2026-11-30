import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { useDataClient } from '@/hooks/api/use-data-client'
import { activityRunId } from '@/lib/activity-run'
import { createActivityBatcher } from '@/lib/activity-batcher'
import { queryKeys } from '@/lib/query-keys'

/** When the activity stream last said anything, for the status bar's "last event" reading. */
interface ActivityPulseState {
  readonly lastEventAt: string | null
  readonly count: number
  readonly note: (at: string) => void
}

export const useActivityPulseStore = create<ActivityPulseState>((set) => ({
  lastEventAt: null,
  count: 0,
  note: (at) => set((state) => ({ lastEventAt: at, count: state.count + 1 })),
}))

/** Tracks browser online/offline state safely (works in Electron and Node SSR tests). */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])
  return online
}

/**
 * Mounted once while signed in. The activity stream (GET /activity, relayed by main) is what
 * tells the cache a run moved: any event refreshes the run list, and an event that names a run
 * refreshes that run too, batched so a burst costs one refresh.
 *
 * When the browser loses and regains connectivity, runs are never mutated — reconnecting only
 * invalidates read queries so persisted backend state re-hydrates automatically.
 */
export function useActivitySubscription(): void {
  const client = useDataClient()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (client === null) return
    // A burst (the replay on connect, a busy heal) refreshes each query once, not per event.
    const batcher = createActivityBatcher((runIds) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() })
      for (const runId of runIds) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) })
      }
    })
    const stop = client.subscribeActivity((message, at) => {
      useActivityPulseStore.getState().note(at)
      batcher.note(activityRunId(message.data))
    })
    const onReconnect = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.runsPrefix() })
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', onReconnect)
    }
    return () => {
      stop()
      batcher.cancel()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onReconnect)
      }
    }
  }, [client, queryClient])
}
