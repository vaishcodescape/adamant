// Ported from traycer clients/gui-app/src/hooks/settings/use-settings-availability-context.ts
// (MIT), for Adamant's one-field context.
import { useMemo } from 'react'
import { desktopBridge } from '@/lib/api/data-client'
import { type SettingsAvailabilityContext } from '@/lib/settings/settings-availability'

/** The shell facts every settings row and search entry is gated on. */
export function useSettingsAvailabilityContext(): SettingsAvailabilityContext {
  const desktop = desktopBridge() !== null
  return useMemo(() => ({ desktop }), [desktop])
}
