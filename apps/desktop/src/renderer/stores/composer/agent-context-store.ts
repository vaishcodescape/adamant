import { create } from 'zustand'
import { type AgentPromptContext } from '@adamant/desktop-contract'

interface AgentContextState {
  /** What the app knows about each chat's repository, kept current by the view that shows it. */
  readonly contexts: Readonly<Record<string, AgentPromptContext>>
  readonly setContext: (chatKey: string, context: AgentPromptContext) => void
}

export const useAgentContextStore = create<AgentContextState>((set) => ({
  contexts: {},
  setContext: (chatKey, context) =>
    set((state) => ({ contexts: { ...state.contexts, [chatKey]: context } })),
}))
