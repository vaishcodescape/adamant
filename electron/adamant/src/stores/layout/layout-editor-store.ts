import { create } from 'zustand'

interface LayoutEditorState {
  readonly session: null
}

export const useLayoutEditorStore = create<LayoutEditorState>(() => ({ session: null }))
