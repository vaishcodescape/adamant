import { create } from 'zustand'
import { type AgentPromptTurn } from '@adamant/shared'

interface AgentRunState {
  readonly turns: Readonly<Record<string, AgentPromptTurn>>
  readonly setTurn: (chatKey: string, turn: AgentPromptTurn) => void
}

export const useAgentRunStore = create<AgentRunState>((set) => ({
  turns: {},
  setTurn: (chatKey, turn) =>
    set((state) =>
      state.turns[chatKey] === turn ? state : { turns: { ...state.turns, [chatKey]: turn } },
    ),
}))
