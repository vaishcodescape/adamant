import { type SettingsSectionId } from '@/lib/settings-sections'

export type TabNavigationIntent =
  | { readonly kind: 'heal'; readonly runId: string }
  | { readonly kind: 'repository'; readonly repoId: string }
  | { readonly kind: 'workspace'; readonly workspaceKey: string }
  | { readonly kind: 'home' }
  | { readonly kind: 'history' }
  | { readonly kind: 'settings'; readonly section: SettingsSectionId }

export function healTabIntent(runId: string): Extract<TabNavigationIntent, { kind: 'heal' }> {
  return { kind: 'heal', runId }
}

export function repositoryTabIntent(
  repoId: string,
): Extract<TabNavigationIntent, { kind: 'repository' }> {
  return { kind: 'repository', repoId }
}

export function workspaceTabIntent(
  workspaceKey: string,
): Extract<TabNavigationIntent, { kind: 'workspace' }> {
  return { kind: 'workspace', workspaceKey }
}

export function homeTabIntent(): Extract<TabNavigationIntent, { kind: 'home' }> {
  return { kind: 'home' }
}

export function historyTabIntent(): Extract<TabNavigationIntent, { kind: 'history' }> {
  return { kind: 'history' }
}

export function settingsTabIntent(
  section: SettingsSectionId,
): Extract<TabNavigationIntent, { kind: 'settings' }> {
  return { kind: 'settings', section }
}
