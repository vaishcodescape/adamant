import { type NavigateOptions } from '@tanstack/react-router'
import { type TabNavigationIntent } from '@/lib/tab-navigation/intents'
import { HISTORY_ROUTE } from '@/lib/routes'
import { isHealPath, healIdFromPath } from '@/stores/tabs/kinds/heal'
import { isHistoryPath } from '@/stores/tabs/kinds/history'
import { isHomePath } from '@/stores/tabs/kinds/home'
import { repositoryIdFromPath } from '@/stores/tabs/kinds/repository'
import { workspaceKeyFromPath } from '@/stores/tabs/kinds/workspace'
import {
  isSettingsPath,
  normalizeSettingsPath,
  settingsRouteOptions,
  settingsSectionFromPath,
} from '@/stores/tabs/kinds/settings'
import { type HeaderTab, type HeaderTabKind, type TabRef } from '@/stores/tabs/types'

export { type HeaderTabKind }

export function tabResolveIntent(tab: HeaderTab): TabNavigationIntent {
  switch (tab.kind) {
    case 'heal':
      return { kind: 'heal', runId: tab.runId }
    case 'repository':
      return { kind: 'repository', repoId: tab.repositoryId }
    case 'workspace':
      return { kind: 'workspace', workspaceKey: tab.workspaceKey }
    case 'home':
      return { kind: 'home' }
    case 'history':
      return { kind: 'history' }
    case 'settings':
      return {
        kind: 'settings',
        section: settingsSectionFromPath(normalizeSettingsPath(tab.lastPath)),
      }
  }
}

export function tabRouteOptions(intent: TabNavigationIntent): NavigateOptions {
  switch (intent.kind) {
    case 'heal':
      return { to: '/heals/$runId', params: { runId: intent.runId } }
    case 'repository':
      return { to: '/repositories/$repoId', params: { repoId: intent.repoId } }
    case 'workspace':
      return { to: '/workspaces/$workspaceKey', params: { workspaceKey: intent.workspaceKey } }
    case 'home':
      return { to: '/' }
    case 'history':
      return { to: HISTORY_ROUTE }
    case 'settings':
      return settingsRouteOptions(intent.section)
  }
}

/** Closing a tab only removes it from the strip; nothing a heal owns is lost. */
export function tabRequestClose(tab: HeaderTab, close: (ref: TabRef) => void): void {
  if (tab.kind === 'home') return
  close({ kind: tab.kind, id: tab.id })
}

export function tabRequiresCloseConfirm(_tab: HeaderTab): boolean {
  return false
}

/** Heals and repositories are singletons: a second tab of the same run would be the same page. */
export function tabDuplicate(_tab: HeaderTab): TabNavigationIntent | null {
  return null
}

export function tabMatchesPath(tab: HeaderTab, pathname: string): boolean {
  switch (tab.kind) {
    case 'heal':
      return isHealPath(pathname) && healIdFromPath(pathname) === tab.runId
    case 'repository':
      return repositoryIdFromPath(pathname) === tab.repositoryId
    case 'workspace':
      return workspaceKeyFromPath(pathname) === tab.workspaceKey
    case 'home':
      return isHomePath(pathname)
    case 'history':
      return isHistoryPath(pathname)
    case 'settings':
      return isSettingsPath(pathname)
  }
}

/** The tab a pathname belongs to, for navigations that did not come from the strip. */
export function tabRefForPath(pathname: string): TabRef | null {
  const runId = healIdFromPath(pathname)
  if (runId !== null) return { kind: 'heal', id: runId }
  const repoId = repositoryIdFromPath(pathname)
  if (repoId !== null) return { kind: 'repository', id: repoId }
  const workspaceKey = workspaceKeyFromPath(pathname)
  if (workspaceKey !== null) return { kind: 'workspace', id: workspaceKey }
  if (isHistoryPath(pathname)) return { kind: 'history', id: 'history' }
  if (isSettingsPath(pathname)) return { kind: 'settings', id: 'settings' }
  return null
}
