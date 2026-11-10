// After traycer clients/gui-app/src/components/layout/bridges/prevent-sleep-controller.tsx (MIT).
import { useEffect, type ReactNode } from 'react'
import { isActiveHealStatus } from '@/hooks/heals/use-heal-activity'
import { desktopBridge } from '@/lib/api/data-client'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { useSettingsStore } from '@/stores/settings/settings-store'

/**
 * Holds the computer awake while a heal is running, when General ▸ "Prevent sleep while
 * running" is on. Main owns the blocker and releases it on quit.
 */
export function PreventSleepController(): ReactNode {
  const enabled = useSettingsStore((state) => state.preventSleepWhileRunning)
  const working = useHealDirectoryStore((state) =>
    Object.values(state.heals).some((heal) => isActiveHealStatus(heal.status)),
  )
  const hold = enabled && working
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    void bridge.setPreventSleep(hold).catch(() => undefined)
    return () => {
      if (hold) void bridge.setPreventSleep(false).catch(() => undefined)
    }
  }, [hold])
  return null
}
