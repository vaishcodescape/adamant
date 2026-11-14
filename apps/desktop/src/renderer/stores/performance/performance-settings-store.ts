import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

/**
 * Which folders are scanned for performance problems on their own whenever their HEAD moves.
 * On unless switched off: a scan reads committed code only and changes nothing.
 */
interface PerformanceSettingsState {
  /** Folders the user switched automatic scans off for. */
  readonly manualOnly: readonly string[]
  readonly setAutoScan: (folderPath: string, auto: boolean) => void
}

export const usePerformanceSettingsStore = create<PerformanceSettingsState>()(
  persist(
    (set, get) => ({
      manualOnly: [],
      setAutoScan: (folderPath, auto) => {
        const rest = get().manualOnly.filter((path) => path !== folderPath)
        set({ manualOnly: auto ? rest : [...rest, folderPath] })
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.performance)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ manualOnly: state.manualOnly }),
      // The saved file is the user's to edit: only strings come back out of it.
      merge: (persistedState, currentState) => {
        const saved =
          typeof persistedState === 'object' &&
          persistedState !== null &&
          'manualOnly' in persistedState &&
          Array.isArray(persistedState.manualOnly)
            ? persistedState.manualOnly
            : []
        return {
          ...currentState,
          manualOnly: saved
            .filter((path): path is string => typeof path === 'string')
            .slice(0, 500),
        }
      },
    },
  ),
)
