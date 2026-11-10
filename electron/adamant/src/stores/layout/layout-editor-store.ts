// Stub for traycer clients/gui-app/src/stores/layout/layout-editor-store.ts (MIT): the layout
// editor's session (dropped). Readers ask whether a session is open; one never is.
import { create } from 'zustand'

interface LayoutEditorState {
  readonly session: null
}

export const useLayoutEditorStore = create<LayoutEditorState>(() => ({ session: null }))
