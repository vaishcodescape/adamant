import { useEffect } from 'react'
import { useMutation } from '@tanstack/react-query'
import { type DesktopNotification, type NotificationActivation } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { notifyMutationKeys } from '@/lib/query-keys/notify'

/** What the test button sends: no heal, so a click only brings the window forward. */
const TEST_NOTIFICATION: DesktopNotification = {
  title: 'Adamant notifications are on',
  body: 'This is what a heal that needs you will look like.',
  runId: null,
}

async function show(notification: DesktopNotification): Promise<boolean> {
  const bridge = desktopBridge()
  if (bridge === null) return false
  try {
    return await bridge.showNotification(notification)
  } catch (err) {
    throw new Error(bridgeMessage(err, 'Could not show the notification.'), { cause: err })
  }
}

/**
 * Shows one operating-system notification. Resolves false when this system cannot show one, or
 * outside the desktop app.
 */
export function useNotificationShowMutation() {
  return useMutation<boolean, Error, DesktopNotification>({
    mutationKey: notifyMutationKeys.show(),
    mutationFn: show,
  })
}

/** The Settings test button: one notification, whatever the switches say. */
export function useNotificationTestMutation() {
  return useMutation<boolean, Error, void>({
    mutationKey: notifyMutationKeys.test(),
    mutationFn: () => show(TEST_NOTIFICATION),
  })
}

/**
 * Opens the operating system's notification settings. Resolves false where the system has no
 * page to open.
 */
export function useNotificationSystemSettingsMutation() {
  return useMutation<boolean, Error, void>({
    mutationKey: notifyMutationKeys.openSystemSettings(),
    mutationFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) return false
      try {
        return await bridge.openNotificationSettings()
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not open the system settings.'), { cause: err })
      }
    },
  })
}

/**
 * Calls back for each notification the person clicks, after main has brought the window
 * forward. Mounted once: a click made while the window was closed is delivered to the first
 * subscriber.
 */
export function useNotificationActivation(
  onActivated: (activation: NotificationActivation) => void,
): void {
  useEffect(() => {
    const bridge = desktopBridge()
    if (bridge === null) return
    return bridge.onNotificationActivated(onActivated)
  }, [onActivated])
}
