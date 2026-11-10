// Ported from traycer clients/gui-app/src/stores/tabs/kinds/settings.tsx (MIT). Settings lives
// at `/settings/<section>`; its surface is the route.
import { Settings } from 'lucide-react'
import { SETTINGS_ROUTE_PREFIX } from '@/lib/routes'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '@/lib/settings-sections'
import { type HeaderTab, type SystemTab } from '@/stores/tabs/types'

const SETTINGS_TAB_LABEL = 'Settings'
const SETTINGS_DEFAULT_PATH = `${SETTINGS_ROUTE_PREFIX}/general`

export function settingsRouteOptions(section: SettingsSectionId) {
  return { to: '/settings/$section', params: { section } } as const
}

export function settingsHeaderTab(source: SystemTab): Extract<HeaderTab, { kind: 'settings' }> {
  const canonicalPath =
    source.lastPath === null ? null : settingsSectionPath(settingsSectionFromPath(source.lastPath))
  return {
    kind: 'settings',
    id: 'settings',
    route: canonicalPath ?? SETTINGS_DEFAULT_PATH,
    name: source.name.length > 0 ? source.name : SETTINGS_TAB_LABEL,
    icon: Settings,
    appearance: null,
    canDuplicate: false,
    canOpenInNewWindow: false,
    lastPath: canonicalPath,
  }
}

export function defaultSettingsTabName(): string {
  return SETTINGS_TAB_LABEL
}

export function settingsDefaultPath(): string {
  return SETTINGS_DEFAULT_PATH
}

export function settingsSectionPath(section: SettingsSectionId): string {
  return `${SETTINGS_ROUTE_PREFIX}/${section}`
}

export function settingsOwnsPath(pathname: string): boolean {
  return pathname.startsWith(SETTINGS_ROUTE_PREFIX)
}

export function settingsSectionFromPath(pathname: string | null): SettingsSectionId {
  if (pathname === null) return 'general'
  const match = SETTINGS_SECTIONS.find((section) => settingsSectionPath(section.id) === pathname)
  return match === undefined ? 'general' : match.id
}

export function isSettingsPath(pathname: string): boolean {
  return (
    pathname === SETTINGS_ROUTE_PREFIX ||
    pathname === `${SETTINGS_ROUTE_PREFIX}/` ||
    pathname.startsWith(`${SETTINGS_ROUTE_PREFIX}/`)
  )
}

export function normalizeSettingsPath(pathname: string | null): string | null {
  if (pathname === null) return null
  return isSettingsPath(pathname) ? pathname : null
}
