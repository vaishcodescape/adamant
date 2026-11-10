// Ported from traycer clients/gui-app/src/components/layout/tabs/header-tab-presentation.ts (MIT).
// A heal's title is its tab name ("repo · short sha"), so there is no live title to fold in; the
// indicators come from the heal directory and read marks instead of host notification feeds.
import { useMemo } from 'react'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import {
  healAttention,
  healIndicatorState,
  useHealReadStore,
} from '@/hooks/heals/use-heal-activity'
import { type SurfaceNotificationIndicators } from '@/components/notifications/notification-indicator-context'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'
import { type SplitSide } from '@/stores/tabs/layout'
import { type HeaderTab } from '@/stores/tabs/types'
import { type HeaderStripMember } from '@/stores/tabs/use-header-tabs'

interface HeaderTabTitle {
  readonly resolvedTabName: string
  readonly displayName: string
}

export function useHeaderTabTitle(tab: HeaderTab): HeaderTabTitle {
  return { resolvedTabName: tab.name, displayName: tab.name }
}

/** What a split's half is called: its tab's title, or what an empty half offers. */
export function useSplitMemberLabel(member: HeaderStripMember): string {
  if (member.kind === 'fillable') return splitSlotLabel(member.slot)
  return member.tab.name
}

export interface HeaderTabIndicators {
  readonly runIds: ReadonlyArray<string>
  readonly indicators: SurfaceNotificationIndicators
}

export function useHeaderTabIndicators(tabs: ReadonlyArray<HeaderTab>): HeaderTabIndicators {
  const runIds = useMemo(
    () => tabs.flatMap((tab) => (tab.kind === 'heal' ? [tab.runId] : [])),
    [tabs],
  )
  const heals = useHealDirectoryStore((state) => state.heals)
  const seenAt = useHealReadStore((state) => state.seenAt)
  const indicators = useMemo<SurfaceNotificationIndicators>(() => {
    const byRun: Record<string, NotificationIndicatorState> = {}
    for (const runId of runIds) {
      byRun[runId] = healIndicatorState(healAttention(heals[runId] ?? null, seenAt[runId]))
    }
    return { heals: byRun }
  }, [heals, runIds, seenAt])
  return { runIds, indicators }
}

export function splitSlotLabel(slot: Exclude<SplitSide, { readonly kind: 'tab' }>): string {
  return slot.kind === 'unavailable' ? slot.label : 'Choose view'
}
