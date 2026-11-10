// Stands in for traycer clients/gui-app/src/stores/tabs/use-header-tabs.ts (MIT): the same hooks
// and shapes, resolving Adamant's refs. Traycer resolves an epic ref against the canvas store and
// a draft against the landing store; a heal resolves against the heal directory (the runs query)
// and a repository against the repository list.
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  useHealDirectoryStore,
  type HealEntry,
  type RepositoryEntry,
} from '@/stores/heals/heal-directory-store'
import { healHeaderTab } from '@/stores/tabs/kinds/heal'
import { historyHeaderTab } from '@/stores/tabs/kinds/history'
import { repositoryHeaderTab } from '@/stores/tabs/kinds/repository'
import { settingsHeaderTab } from '@/stores/tabs/kinds/settings'
import { type SplitSide, type StripItem, type SystemTabs } from '@/stores/tabs/layout'
import { makeSelectHeaderItem, selectHeaderStripItemIds } from '@/stores/tabs/selectors'
import { useTabsStore } from '@/stores/tabs/store'
import { type HeaderTab, type TabRef } from '@/stores/tabs/types'

export type HeaderStripItem =
  | {
      readonly kind: 'tab'
      readonly id: string
      readonly tab: HeaderTab
    }
  | {
      readonly kind: 'split'
      readonly id: string
      readonly focusedSide: 'left' | 'right'
      readonly left: HeaderStripMember
      readonly right: HeaderStripMember
    }

export type HeaderStripMember =
  | { readonly kind: 'tab'; readonly tab: HeaderTab }
  | {
      readonly kind: 'fillable'
      readonly slot: Exclude<SplitSide, { readonly kind: 'tab' }>
    }

interface HeaderTabSources {
  readonly heals: Readonly<Record<string, HealEntry>>
  readonly repositories: Readonly<Record<string, RepositoryEntry>>
  readonly systemTabs: SystemTabs
}

// Tabs are compared by identity downstream (memo, row props), so a ref keeps its object until
// what it is built from changes.
const tabCache = new Map<string, { readonly source: unknown; readonly tab: HeaderTab }>()

function memoized(key: string, source: unknown, build: () => HeaderTab): HeaderTab {
  const cached = tabCache.get(key)
  if (cached !== undefined && cached.source === source) return cached.tab
  const tab = build()
  tabCache.set(key, { source, tab })
  return tab
}

function resolveRef(ref: TabRef, sources: HeaderTabSources): ReadonlyArray<HeaderTab> {
  switch (ref.kind) {
    case 'heal': {
      const entry = sources.heals[ref.id] ?? null
      return [memoized(`heal:${ref.id}`, entry, () => healHeaderTab(ref.id, entry))]
    }
    case 'repository': {
      const entry = sources.repositories[ref.id] ?? null
      return [memoized(`repository:${ref.id}`, entry, () => repositoryHeaderTab(ref.id, entry))]
    }
    case 'history': {
      const source = sources.systemTabs.history
      if (source === null) return []
      return [memoized('history', source, () => historyHeaderTab(source))]
    }
    case 'settings': {
      const source = sources.systemTabs.settings
      if (source === null) return []
      return [memoized('settings', source, () => settingsHeaderTab(source))]
    }
    case 'home':
      return []
  }
}

function useSources(): HeaderTabSources {
  const heals = useHealDirectoryStore((state) => state.heals)
  const repositories = useHealDirectoryStore((state) => state.repositories)
  const systemTabs = useTabsStore(useShallow((state) => state.systemTabs))
  return useMemo(() => ({ heals, repositories, systemTabs }), [heals, repositories, systemTabs])
}

function currentSources(): HeaderTabSources {
  const directory = useHealDirectoryStore.getState()
  return {
    heals: directory.heals,
    repositories: directory.repositories,
    systemTabs: useTabsStore.getState().systemTabs,
  }
}

export function useHeaderTabs(): ReadonlyArray<HeaderTab> {
  const stripOrder = useTabsStore(useShallow((state) => state.stripOrder))
  const sources = useSources()
  return useMemo(() => stripOrder.flatMap((ref) => resolveRef(ref, sources)), [stripOrder, sources])
}

function projectHeaderStripMember(side: SplitSide, sources: HeaderTabSources): HeaderStripMember {
  if (side.kind !== 'tab') return { kind: 'fillable', slot: side }
  const tab = resolveRef(side.ref, sources).at(0)
  if (tab !== undefined) return { kind: 'tab', tab }
  return {
    kind: 'fillable',
    slot: { kind: 'unavailable', previousRef: side.ref, label: 'Tab unavailable' },
  }
}

function projectHeaderStripItem(
  item: StripItem,
  sources: HeaderTabSources,
): ReadonlyArray<HeaderStripItem> {
  if (item.kind === 'tab') {
    return resolveRef(item.ref, sources).map((tab) => ({ kind: 'tab' as const, id: item.id, tab }))
  }
  return [
    {
      kind: 'split',
      id: item.id,
      focusedSide: item.focusedSide,
      left: projectHeaderStripMember(item.left, sources),
      right: projectHeaderStripMember(item.right, sources),
    },
  ]
}

export function useHeaderStripItems(): ReadonlyArray<HeaderStripItem> {
  const items = useTabsStore(useShallow((state) => state.items))
  const sources = useSources()
  return useMemo(
    () => items.flatMap((item) => projectHeaderStripItem(item, sources)),
    [items, sources],
  )
}

export function useHeaderStripItemIds(): ReadonlyArray<string> {
  return useTabsStore(useShallow(selectHeaderStripItemIds))
}

export function useHeaderStripItem(itemId: string): HeaderStripItem | null {
  const selector = useMemo(() => makeSelectHeaderItem(itemId), [itemId])
  const item = useTabsStore(selector)
  const sources = useSources()
  return useMemo(() => {
    if (item === null) return null
    return projectHeaderStripItem(item, sources).at(0) ?? null
  }, [item, sources])
}

/** Traycer folds the account's tab appearance in here; Adamant's tabs draw as their kind ships. */
export function useAppearanceHeaderStripItem(itemId: string): HeaderStripItem | null {
  return useHeaderStripItem(itemId)
}

export function useHeaderTabForRef(ref: TabRef | null): HeaderTab | null {
  const sources = useSources()
  return useMemo(
    () => (ref === null ? null : (resolveRef(ref, sources).at(0) ?? null)),
    [ref, sources],
  )
}

export function useHeaderTab(ref: TabRef | null): HeaderTab | null {
  return useHeaderTabForRef(ref)
}

/** The strip item a ref sits in, or `null`. */
export function useHeaderStripItemId(ref: TabRef | null): string | null {
  return useTabsStore((state) => {
    if (ref === null) return null
    const item = state.items.find((candidate) =>
      candidate.kind === 'tab'
        ? candidate.ref.kind === ref.kind && candidate.ref.id === ref.id
        : [candidate.left, candidate.right].some(
            (side) => side.kind === 'tab' && side.ref.kind === ref.kind && side.ref.id === ref.id,
          ),
    )
    return item?.id ?? null
  })
}

/** Non-hook variant for keybinding dispatch and close-flow. */
export function getHeaderTabs(): ReadonlyArray<HeaderTab> {
  const sources = currentSources()
  return useTabsStore.getState().stripOrder.flatMap((ref) => resolveRef(ref, sources))
}

export function getHeaderTab(ref: TabRef): HeaderTab | null {
  return resolveRef(ref, currentSources()).at(0) ?? null
}
