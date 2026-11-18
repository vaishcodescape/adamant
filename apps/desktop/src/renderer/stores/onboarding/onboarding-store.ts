import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
  basePersistOptions,
  localSettingsStorage,
  persistKey,
  STORE_KEYS,
} from '@/lib/persist'

interface OnboardingState {
  completed: boolean
  open: boolean
  setOpen: (open: boolean) => void
  complete: () => void
}

export const useOnboardingStore = create<OnboardingState>()(
  persist(
    (set) => ({
      completed: false,
      open: false,
      setOpen: (open) => set({ open }),
      complete: () => set({ completed: true, open: false }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.onboarding)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state) => ({ completed: state.completed }),
    },
  ),
)
