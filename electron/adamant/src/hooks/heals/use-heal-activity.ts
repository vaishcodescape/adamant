import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { type RunStatus } from '@adamant/shared'
import { useHealDirectoryStore, type HealEntry } from '@/stores/heals/heal-directory-store'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  type NotificationIndicatorState,
} from '@/stores/notifications/notification-indicator-state'

/**
 * What the strip's rows read about a heal, in the vocabulary Traycer's rows read about an epic
 * (`useSideTabLiveAgents`, `useEpicActivityStatus`). A heal has one agent, the hosted pipeline,
 * so its meter is one pip that is lit while the run is active; there is no background tier, and
 * the API always answers for its own runs, so coverage is always served.
 */
export interface HealActivity {
  readonly turn: 0 | 1
  readonly background: 0
  readonly coverage: 'served'
}

export type HealActivityStatus = 'idle' | 'turn' | 'background'

/** What a waiting row waits on, in Traycer's vocabulary; a heal only ever waits on review. */
export type WaitingReason = 'approval' | 'reply'

/** Why a heal needs the user: a PR waiting on review, a run that failed, a merge not yet seen. */
export type HealAttention = 'approval' | 'failed' | 'unread'

const ACTIVE: ReadonlySet<RunStatus> = new Set(['queued', 'running', 'publishing'])
const NEEDS_REVIEW: ReadonlySet<RunStatus> = new Set(['awaiting_hitl', 'changes_requested'])
const FAILED: ReadonlySet<RunStatus> = new Set(['failed', 'aborted'])

export function isActiveHealStatus(status: RunStatus): boolean {
  return ACTIVE.has(status)
}

const IDLE: HealActivity = { turn: 0, background: 0, coverage: 'served' }
const WORKING: HealActivity = { turn: 1, background: 0, coverage: 'served' }

/**
 * When the user last looked at each heal (opened its tab). A finished heal is "unread" until it
 * is looked at after it finished, which is how a merge that happened overnight still shows.
 */
interface HealReadState {
  readonly seenAt: Readonly<Record<string, string>>
  readonly markSeen: (runId: string) => void
}

// Enough for every heal a strip or history page shows; older marks only ever read as "seen".
const MAX_SEEN_MARKS = 500

export const useHealReadStore = create<HealReadState>()(
  persist(
    (set) => ({
      seenAt: {},
      markSeen: (runId) =>
        set((state) => {
          const entries = Object.entries(state.seenAt).filter(([id]) => id !== runId)
          const kept = entries.slice(Math.max(0, entries.length - (MAX_SEEN_MARKS - 1)))
          return { seenAt: { ...Object.fromEntries(kept), [runId]: new Date().toISOString() } }
        }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.healReads)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ seenAt: state.seenAt }),
    },
  ),
)

export function healActivity(entry: HealEntry | null): HealActivity {
  return entry !== null && ACTIVE.has(entry.status) ? WORKING : IDLE
}

export function healAttention(
  entry: HealEntry | null,
  seenAt: string | undefined,
): HealAttention | null {
  if (entry === null) return null
  if (NEEDS_REVIEW.has(entry.status)) return 'approval'
  const unseen = seenAt === undefined || Date.parse(seenAt) < Date.parse(entry.updatedAt)
  if (FAILED.has(entry.status)) return unseen ? 'failed' : null
  if (entry.status === 'succeeded') return unseen ? 'unread' : null
  return null
}

export function healIndicatorState(attention: HealAttention | null): NotificationIndicatorState {
  switch (attention) {
    case 'approval':
      return { ...EMPTY_NOTIFICATION_INDICATOR_STATE, pendingApproval: true }
    case 'failed':
      return {
        ...EMPTY_NOTIFICATION_INDICATOR_STATE,
        unreadFailure: true,
        unreadTerminalFailure: true,
      }
    case 'unread':
      return { ...EMPTY_NOTIFICATION_INDICATOR_STATE, unreadDone: true }
    case null:
      return EMPTY_NOTIFICATION_INDICATOR_STATE
  }
}

export function useHealActivity(runId: string | null): HealActivity {
  return useHealDirectoryStore((state) =>
    healActivity(runId === null ? null : (state.heals[runId] ?? null)),
  )
}

export function useHealActivityStatus(runId: string | null): HealActivityStatus {
  return useHealActivity(runId).turn === 1 ? 'turn' : 'idle'
}

export function useHealAttention(runId: string | null): HealAttention | null {
  const entry = useHealDirectoryStore((state) =>
    runId === null ? null : (state.heals[runId] ?? null),
  )
  const seenAt = useHealReadStore((state) => (runId === null ? undefined : state.seenAt[runId]))
  return healAttention(entry, seenAt)
}

export function useHealIndicatorState(runId: string | null): NotificationIndicatorState {
  return healIndicatorState(useHealAttention(runId))
}

/** Traycer's waiting reason: what an amber row is waiting on. A heal only waits on review. */
export function useHealWaitingReason(runId: string | null): 'approval' | null {
  return useHealAttention(runId) === 'approval' ? 'approval' : null
}
