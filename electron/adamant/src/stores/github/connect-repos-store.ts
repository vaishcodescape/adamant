import { create } from 'zustand'

/** New heal opens this. Home itself does not. */
interface ConnectReposState {
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
}

export const useConnectReposStore = create<ConnectReposState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}))
