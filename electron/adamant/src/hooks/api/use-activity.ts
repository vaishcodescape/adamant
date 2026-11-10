import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { useDataClient } from '@/hooks/api/use-data-client'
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

/**
 * Mounted once while signed in. The activity stream (GET /activity, relayed by main) is what
 * tells the cache a run moved: any event refreshes the run list, and an event that names a run
 * refreshes that run too.
 */
export function useActivitySubscription(): void {
  const client = useDataClient()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (client === null) return
    return client.subscribeActivity((message, at) => {
      useActivityPulseStore.getState().note(at)
      // Demo replays its sample feed on subscribe; its lists are already complete.
      if (client.source === 'demo') return
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs(client.source) })
      const runId = message.data.runId
      if (typeof runId === 'string') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.run(client.source, runId) })
      }
    })
  }, [client, queryClient])
}
