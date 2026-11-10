import { CircleDot } from 'lucide-react'
import { healPathname } from '@/lib/routes'
import { getHealEntry, type HealEntry } from '@/stores/heals/heal-directory-store'
import { type HeaderTab } from '@/stores/tabs/types'

/**
 * A heal tab, Adamant's counterpart of Traycer's epic tab: one run, titled "repo · short sha",
 * grouped under its repository. A tab whose run is not in the directory yet (the list is still
 * loading, or the run is older than the list) keeps a title from its id until it arrives.
 */
export function healHeaderTab(
  runId: string,
  entry: HealEntry | null,
): Extract<HeaderTab, { kind: 'heal' }> {
  return {
    kind: 'heal',
    id: runId,
    runId,
    repositoryId: entry?.repositoryId ?? null,
    route: healPathname(runId),
    name: entry?.title ?? `Heal ${runId.slice(0, 8)}`,
    icon: CircleDot,
    canClose: true,
    canDuplicate: false,
    canOpenInNewWindow: false,
  }
}

export function currentHealHeaderTab(runId: string): Extract<HeaderTab, { kind: 'heal' }> {
  return healHeaderTab(runId, getHealEntry(runId))
}

export function isHealPath(pathname: string): boolean {
  return pathname.startsWith('/heals/')
}

export function healIdFromPath(pathname: string): string | null {
  if (!isHealPath(pathname)) return null
  const id = decodeURIComponent(pathname.slice('/heals/'.length).split('/')[0] ?? '')
  return id.length > 0 ? id : null
}
