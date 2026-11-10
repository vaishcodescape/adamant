// Stands in for traycer clients/gui-app/src/lib/tab-navigation/intents.ts (MIT). Traycer's
// intents carry epic, draft, Tracy and migration routing; Adamant's tabs are heals, repositories
// and the three system tabs, so an intent names one of those and nothing else.
import { type SettingsSectionId } from '@/lib/settings-sections'

export type TabNavigationIntent =
  | { readonly kind: 'heal'; readonly runId: string }
  | { readonly kind: 'repository'; readonly repoId: string }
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
