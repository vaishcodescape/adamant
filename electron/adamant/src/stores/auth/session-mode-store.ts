import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'

/**
 * Whether this window is exploring sample data. A live sign-in always wins over it
 * (`useSession`), and signing in or out turns it off.
 */
interface SessionModeState {
  readonly demo: boolean
  readonly setDemo: (demo: boolean) => void
}

export const useSessionModeStore = create<SessionModeState>()(
  persist(
    (set) => ({
      demo: false,
      setDemo: (demo) => set({ demo }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.session)),
      storage: createJSONStorage(() => localSettingsStorage),
    },
  ),
)
