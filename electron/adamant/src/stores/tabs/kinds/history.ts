// Ported from traycer clients/gui-app/src/stores/tabs/kinds/history.tsx (MIT). History is All
// heals; its surface is the `/history` route.
import { History } from 'lucide-react'
import { HISTORY_ROUTE } from '@/lib/routes'
import { type HeaderTab, type SystemTab } from '@/stores/tabs/types'

const HISTORY_TAB_LABEL = 'History'

export function historyHeaderTab(source: SystemTab): Extract<HeaderTab, { kind: 'history' }> {
  return {
    kind: 'history',
    id: 'history',
    route: HISTORY_ROUTE,
    name: source.name.length > 0 ? source.name : HISTORY_TAB_LABEL,
    icon: History,
    canDuplicate: false,
    canOpenInNewWindow: false,
    lastPath: source.lastPath,
  }
}

export function defaultHistoryTabName(): string {
  return HISTORY_TAB_LABEL
}

export function historyDefaultPath(): string {
  return HISTORY_ROUTE
}

export function isHistoryPath(pathname: string): boolean {
  return pathname === HISTORY_ROUTE || pathname === `${HISTORY_ROUTE}/`
}
