import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { type ProviderId } from '@adamant/desktop-contract'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  activeProviderId,
  readDisabledProviderIds,
  withProviderEnabled,
} from '@/lib/providers/provider-enablement'
import { useComposerStore } from '@/stores/composer/composer-store'

/**
 * Which providers are switched off in Settings ▸ Providers. Only that: a provider's default
 * model, effort and access mode are the composer's own choices (`composer-store`), and whether
 * its reading shows in the status bar is the usage store's, so each fact is saved once.
 */
interface ProviderSettingsState {
  /** In provider order. Never every provider: the last enabled one refuses to turn off. */
  readonly disabledProviderIds: readonly ProviderId[]
  readonly setProviderEnabled: (id: ProviderId, enabled: boolean) => void
}

export const useProviderSettingsStore = create<ProviderSettingsState>()(
  persist(
    (set, get) => ({
      disabledProviderIds: [],
      setProviderEnabled: (id, enabled) => {
        const current = get().disabledProviderIds
        const next = withProviderEnabled(current, id, enabled)
        if (
          next.length === current.length &&
          next.every((entry, index) => entry === current[index])
        ) {
          return
        }
        set({ disabledProviderIds: next })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.providers)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ disabledProviderIds: state.disabledProviderIds }),
      // The saved file is the user's to edit: only known ids come back out of it.
      merge: (persistedState, currentState) => ({
        ...currentState,
        disabledProviderIds: readDisabledProviderIds(
          typeof persistedState === 'object' &&
            persistedState !== null &&
            'disabledProviderIds' in persistedState
            ? persistedState.disabledProviderIds
            : [],
        ),
      }),
    },
  ),
)

/**
 * The provider an Agent prompt runs on: the composer's choice while that provider is enabled,
 * else the first enabled one. Read this instead of the composer store's `provider` wherever the
 * answer decides what runs.
 */
export function useActiveProviderId(): ProviderId {
  const selected = useComposerStore((state) => state.provider)
  const disabled = useProviderSettingsStore((state) => state.disabledProviderIds)
  return activeProviderId(selected, disabled)
}
