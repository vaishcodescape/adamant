// Stands in for traycer clients/gui-app/src/lib/tab-navigation.ts (MIT). Traycer's controller
// (2.3k lines) coordinates epic sessions, drafts, Tracy, hosts and split pairs before it routes.
// Adamant's tabs have no session to prepare: activating one puts it in the strip, focuses it
// and navigates to its route, in that order, so the route never renders a tab the strip lacks.
import { type NavigateFn, type NavigateOptions } from '@tanstack/react-router'
import { useHealReadStore } from '@/hooks/heals/use-heal-activity'
import { getHealEntry, getRepositoryEntry } from '@/stores/heals/heal-directory-store'
import { defaultHistoryTabName } from '@/stores/tabs/kinds/history'
import { defaultSettingsTabName, settingsSectionPath } from '@/stores/tabs/kinds/settings'
import { tabRouteOptions } from '@/stores/tabs/registry'
import { useTabsStore } from '@/stores/tabs/store'
import { type TabRef } from '@/stores/tabs/types'
import { type TabNavigationIntent } from '@/lib/tab-navigation/intents'

export {
  healTabIntent,
  historyTabIntent,
  homeTabIntent,
  repositoryTabIntent,
  settingsTabIntent,
  type TabNavigationIntent,
} from '@/lib/tab-navigation/intents'

export type TabActivationIntent = TabNavigationIntent

export interface TabNavigationOptions {
  readonly replace?: boolean
  readonly search?: NavigateOptions['search']
  /** Called when the activation was refused; Adamant never refuses one. */
  readonly onRejected?: () => void
}

/** The strip side of an activation: the tab exists, is focused, and heals sit in their group. */
export function prepareTabIntent(intent: TabNavigationIntent): void {
  const store = useTabsStore.getState()
  switch (intent.kind) {
    case 'home':
      useTabsStore.setState({ activeItemId: null })
      return
    case 'history':
      store.openSystemTab({ kind: 'history', name: defaultHistoryTabName(), lastPath: null })
      store.focusRef({ kind: 'history', id: 'history' })
      return
    case 'settings':
      store.openSystemTab({
        kind: 'settings',
        name: defaultSettingsTabName(),
        lastPath: settingsSectionPath(intent.section),
      })
      store.rememberSystemTabPath('settings', settingsSectionPath(intent.section))
      store.focusRef({ kind: 'settings', id: 'settings' })
      return
    case 'heal': {
      const ref: TabRef = { kind: 'heal', id: intent.runId }
      store.ensurePresent(ref)
      assignRepositoryGroup(ref, getHealEntry(intent.runId)?.repositoryId ?? null)
      store.focusRef(ref)
      useHealReadStore.getState().markSeen(intent.runId)
      return
    }
    case 'repository': {
      const ref: TabRef = { kind: 'repository', id: intent.repoId }
      store.ensurePresent(ref)
      assignRepositoryGroup(ref, intent.repoId)
      store.focusRef(ref)
      return
    }
  }
}

/** Repositories are the strip's groups: name and colour derived, never edited. */
export function assignRepositoryGroup(ref: TabRef, repositoryId: string | null): void {
  if (repositoryId === null) return
  const repository = getRepositoryEntry(repositoryId)
  if (repository === null) return
  useTabsStore.getState().setRepositoryGroup(ref, {
    id: `repo:${repository.id}`,
    name: repository.name,
    color: repository.color,
  })
}

export function activateTabIntent(
  navigate: NavigateFn,
  intent: TabActivationIntent,
  options: TabNavigationOptions | undefined,
): boolean {
  prepareTabIntent(intent)
  void navigate({
    ...tabRouteOptions(intent),
    ...(options?.replace === undefined ? {} : { replace: options.replace }),
    ...(options?.search === undefined ? {} : { search: options.search }),
  } as NavigateOptions)
  return true
}

export function navigateToTabIntent(
  navigate: NavigateFn,
  intent: TabActivationIntent,
  options: Pick<NavigateOptions, 'replace'> | undefined,
): void {
  activateTabIntent(
    navigate,
    intent,
    options?.replace === undefined ? undefined : { replace: options.replace },
  )
}
