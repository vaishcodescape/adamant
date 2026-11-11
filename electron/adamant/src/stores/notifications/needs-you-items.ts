import { useMemo } from 'react'
import { healAttention, useHealReadStore } from '@/hooks/heals/use-heal-activity'
import { useHealDirectoryStore, type HealEntry } from '@/stores/heals/heal-directory-store'

/**
 * Why a heal needs the person. `reply` is an agent's question: no heal raises it, and it
 * stays so the strip's badge vocabulary (`RailBadgeKind`) maps onto a reason without a cast.
 */
export type NeedsYouReason = 'approval' | 'reply' | 'failed'

export interface NeedsYouItem {
  /** Stable per heal and reason; keys the row and names it to the announcer. */
  readonly id: string
  readonly runId: string
  readonly reason: NeedsYouReason
  /** The heal's title, "repo · short sha". */
  readonly taskTitle: string
  /** The agent that asked; a heal's one agent is the pipeline, so there is none. */
  readonly agentTitle: string | null
  /** When the heal came to need the person: its last update, in ms. */
  readonly createdAt: number
}

/** The heal an item belongs to; an item always names one. */
export function needsYouItemEpicId(item: NeedsYouItem): string | null {
  return item.runId
}

/** The items by heal, in the order they came. */
export function groupNeedsYouByEpic(
  items: ReadonlyArray<NeedsYouItem>,
): ReadonlyMap<string, ReadonlyArray<NeedsYouItem>> {
  const byRun = new Map<string, NeedsYouItem[]>()
  for (const item of items) {
    const group = byRun.get(item.runId)
    if (group === undefined) byRun.set(item.runId, [item])
    else group.push(item)
  }
  return byRun
}

export function selectNeedsYouItems(
  order: ReadonlyArray<string>,
  heals: Readonly<Record<string, HealEntry>>,
  seenAt: Readonly<Record<string, string>>,
): ReadonlyArray<NeedsYouItem> {
  return order.flatMap((runId): ReadonlyArray<NeedsYouItem> => {
    const entry = heals[runId]
    if (entry === undefined) return []
    const attention = healAttention(entry, seenAt[runId])
    if (attention !== 'approval' && attention !== 'failed') return []
    return [
      {
        id: `${runId}:${attention}`,
        runId,
        reason: attention,
        taskTitle: entry.title,
        agentTitle: null,
        createdAt: Date.parse(entry.updatedAt),
      },
    ]
  })
}

/** Every heal that needs the person, newest run first. */
export function useNeedsYouItems(): ReadonlyArray<NeedsYouItem> {
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const seenAt = useHealReadStore((state) => state.seenAt)
  return useMemo(() => selectNeedsYouItems(order, heals, seenAt), [order, heals, seenAt])
}
