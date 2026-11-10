// Ported from traycer clients/gui-app/src/stores/tabs/kinds/home.tsx (MIT). Home is the start
// page at `/`; its surface is the route, so the module carries no lazy component.
import { House } from 'lucide-react'
import { homeTabIntent } from '@/lib/tab-navigation/intents'
import { LANDING_ROUTE } from '@/lib/routes'
import { type HeaderTab, type TabRef } from '@/stores/tabs/types'

const HOME_TAB_LABEL = 'Home'

export const HOME_TAB_REF: TabRef = { kind: 'home', id: 'home' }

const HOME_HEADER_TAB: Extract<HeaderTab, { kind: 'home' }> = {
  kind: 'home',
  id: 'home',
  route: LANDING_ROUTE,
  name: HOME_TAB_LABEL,
  icon: House,
  canDuplicate: false,
  canOpenInNewWindow: false,
}

export function homeHeaderTab(): Extract<HeaderTab, { kind: 'home' }> {
  return HOME_HEADER_TAB
}

export function homeRoutePath(): string {
  return LANDING_ROUTE
}

export function isHomePath(pathname: string): boolean {
  return pathname === LANDING_ROUTE || pathname === ''
}

export { homeTabIntent }
