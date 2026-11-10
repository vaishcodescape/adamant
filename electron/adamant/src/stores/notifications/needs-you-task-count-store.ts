// Ported from traycer clients/gui-app/src/stores/notifications/needs-you-task-count-store.ts (MIT)
import { create } from 'zustand'

/**
 * How many heals need the person, counted as the window's tab strip sections
 * them: a heal with no tab once. The strip publishes it. 0 while no strip is
 * mounted.
 */
export const useNeedsYouTaskCountStore = create<{ readonly count: number }>(() => ({ count: 0 }))

/** The notification surfaces' "needs you" count: the heals alone. */
export function useNotificationsNeedsYouCount(): number {
  return useNeedsYouTaskCountStore((state) => state.count)
}
