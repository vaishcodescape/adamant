import { useEffect, useRef, type ReactNode } from 'react'
import { useRepositoriesQuery, useRunsQuery } from '@/hooks/api/use-runs'
import {
  healAttention,
  isActiveHealStatus,
  useHealReadStore,
} from '@/hooks/heals/use-heal-activity'
import { assignRepositoryGroup } from '@/lib/tab-navigation'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { useTabsStore } from '@/stores/tabs/store'

/**
 * Mounted once while signed in. Copies each answer of the runs and repositories queries into
 * the heal directory, and keeps the strip a work queue: a heal that is running or waiting on
 * the user gets a tab without being opened, in its repository's group. A tab the user closes
 * stays closed until that heal changes state again.
 */
export function HealDirectoryBridge(): ReactNode {
  const runs = useRunsQuery().data
  const repositories = useRepositoriesQuery().data
  // What each heal looked like when it was last given a tab, so a closed tab is not re-added.
  const surfaced = useRef(new Map<string, string>())

  useEffect(() => {
    if (runs === undefined) return
    useHealDirectoryStore.getState().setDirectory(runs, repositories ?? [])
    const directory = useHealDirectoryStore.getState()
    const seenAt = useHealReadStore.getState().seenAt
    const tabs = useTabsStore.getState()
    for (const run of runs) {
      const entry = directory.heals[run.id] ?? null
      const attention = healAttention(entry, seenAt[run.id])
      const wanted = isActiveHealStatus(run.status) || attention !== null
      const signature = `${run.status}:${attention ?? ''}`
      const ref = { kind: 'heal' as const, id: run.id }
      const open = tabs.stripOrder.some((item) => item.kind === 'heal' && item.id === run.id)
      if (wanted && !open && surfaced.current.get(run.id) !== signature) {
        tabs.ensurePresentInBackground(ref)
      }
      surfaced.current.set(run.id, signature)
      // The repository list can land after the runs; group whatever is open once it does.
      if (open || wanted) assignRepositoryGroup(ref, run.repositoryId)
    }
  }, [runs, repositories])

  return null
}
