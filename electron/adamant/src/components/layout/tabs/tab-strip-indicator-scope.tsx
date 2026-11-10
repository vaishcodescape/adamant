// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-strip-indicator-scope.tsx
// (MIT). Traycer also scopes chat indicators per host; a heal has one agent and no host.
import { type ReactNode } from 'react'
import { NotificationIndicatorsContext } from '@/components/notifications/notification-indicator-context'
import { type HeaderTabIndicators } from './header-tab-presentation'

/**
 * The notification scope every tab of a strip reads its leading glyph from,
 * fed by the controller's `indicators`.
 */
export function TabStripIndicatorScope(props: {
  readonly indicators: HeaderTabIndicators
  readonly children: ReactNode
}): ReactNode {
  return (
    <NotificationIndicatorsContext.Provider value={props.indicators.indicators}>
      {props.children}
    </NotificationIndicatorsContext.Provider>
  )
}
