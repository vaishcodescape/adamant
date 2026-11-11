import { useMutation } from '@tanstack/react-query'
import { LOCAL_SETTINGS_KEYS } from '@adamant/shared'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { localSettingsStorage } from '@/lib/persist'
import { localAppStateKeysToClear } from '@/lib/settings/local-app-state'

/**
 * Removes every saved store but the session mode from main's settings file, then reloads the
 * window so each store starts from its defaults. Nothing on the Adamant API or on GitHub is
 * touched, and the sign-in (which main holds) stays.
 *
 * Each key is removed through the storage first: a change still waiting to be written is
 * replaced by the removal there, so it cannot land after the reset and bring a store back.
 */
export function useLocalAppStateClearMutation() {
  return useMutation<void, Error, void>({
    mutationKey: ['mutation', 'app', 'clear-local-state'] as const,
    mutationFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) throw new Error('Local app state is kept by the desktop app.')
      const keys = localAppStateKeysToClear(LOCAL_SETTINGS_KEYS)
      for (const key of keys) localSettingsStorage.removeItem(key)
      try {
        await Promise.all(keys.map((key) => bridge.setLocalSetting(key, null)))
      } catch (err) {
        throw new Error(bridgeMessage(err, 'Could not clear the local app state.'), { cause: err })
      }
      // The strip's width and collapse live in the browser's own storage, under the same names.
      try {
        for (const key of keys) localStorage.removeItem(key)
      } catch {
        // Storage can be unavailable; the stores saved by main are already cleared.
      }
      window.location.reload()
    },
  })
}
