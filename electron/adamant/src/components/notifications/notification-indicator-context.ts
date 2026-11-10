// Ported from traycer clients/gui-app/src/components/notifications/notification-indicator-context.ts
// (MIT). Traycer's scope carries host notification records per epic and chat; Adamant's carries
// one indicator state per heal, derived from its run status and read mark.
import { createContext, useContext } from 'react'
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  type NotificationIndicatorState,
} from '@/stores/notifications/notification-indicator-state'

export interface SurfaceNotificationIndicators {
  readonly heals: Readonly<Record<string, NotificationIndicatorState>>
}

const EMPTY_INDICATORS: SurfaceNotificationIndicators = { heals: {} }

export const NotificationIndicatorsContext =
  createContext<SurfaceNotificationIndicators>(EMPTY_INDICATORS)

export function selectNotificationIndicatorState(
  indicators: SurfaceNotificationIndicators,
  runId: string | null,
): NotificationIndicatorState {
  if (runId === null) return EMPTY_NOTIFICATION_INDICATOR_STATE
  return indicators.heals[runId] ?? EMPTY_NOTIFICATION_INDICATOR_STATE
}

export function useSurfaceNotificationIndicatorState(
  runId: string | null,
): NotificationIndicatorState {
  return selectNotificationIndicatorState(useContext(NotificationIndicatorsContext), runId)
}
