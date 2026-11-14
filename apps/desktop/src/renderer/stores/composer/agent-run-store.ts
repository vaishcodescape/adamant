import { create } from 'zustand'
import {
  type AgentAttachment,
  type AgentMode,
  type AgentPromptTurn,
  type ProviderId,
} from '@adamant/desktop-contract'

/** A prompt the agent has taken, with the turn it started: the chat's transcript. */
export interface SentPrompt {
  readonly id: string
  readonly text: string
  readonly mode: AgentMode
  /** The files it was sent with. */
  readonly attachments: ReadonlyArray<AgentAttachment>
  /** The folder it ran in, which a confirmed plan's tasks run in too. */
  readonly folder: string
  /** The coding CLI it ran on, whose mark leads the reply. */
  readonly provider: ProviderId
  /** When the agent took it, for the time the status line counts. */
  readonly startedAt: number
  readonly turn: AgentPromptTurn
}

interface AgentRunState {
  readonly turns: Readonly<Record<string, AgentPromptTurn>>
  /** Prompts the agent took, per chat, oldest first. Kept in memory like the queue. */
  readonly sent: Readonly<Record<string, ReadonlyArray<SentPrompt>>>
  readonly setTurn: (chatKey: string, turn: AgentPromptTurn) => void
  /**
   * Moves a prompt into the transcript once the agent has it, or updates its turn. A failed turn
   * takes it back out: it goes back to the queue to be sent again, and shows in one place only.
   */
  readonly recordSent: (
    chatKey: string,
    message: {
      readonly id: string
      readonly text: string
      readonly mode: AgentMode
      readonly attachments: ReadonlyArray<AgentAttachment>
      readonly provider: ProviderId
    },
    turn: AgentPromptTurn,
    folder: string,
  ) => void
  /** Updates the turn of a prompt already in the transcript. */
  readonly settleSent: (chatKey: string, messageId: string, turn: AgentPromptTurn) => void
}

const NONE: ReadonlyArray<SentPrompt> = []

export function sentOf(
  sent: Readonly<Record<string, ReadonlyArray<SentPrompt>>>,
  chatKey: string,
): ReadonlyArray<SentPrompt> {
  return Object.hasOwn(sent, chatKey) ? (sent[chatKey] ?? NONE) : NONE
}

export const useAgentRunStore = create<AgentRunState>((set) => ({
  turns: {},
  sent: {},
  setTurn: (chatKey, turn) =>
    set((state) =>
      state.turns[chatKey] === turn ? state : { turns: { ...state.turns, [chatKey]: turn } },
    ),
  recordSent: (chatKey, message, turn, folder) =>
    set((state) => {
      const list = sentOf(state.sent, chatKey)
      const others = list.filter((entry) => entry.id !== message.id)
      if (turn.state === 'failed' || turn.messageId !== message.id) {
        return others.length === list.length
          ? state
          : { sent: { ...state.sent, [chatKey]: others } }
      }
      const known = list.find((entry) => entry.id === message.id)
      const entry: SentPrompt = {
        id: message.id,
        text: message.text,
        mode: message.mode,
        attachments: message.attachments,
        folder,
        provider: message.provider,
        startedAt: known?.startedAt ?? Date.now(),
        turn,
      }
      const next =
        known === undefined ? [...list, entry] : list.map((e) => (e === known ? entry : e))
      return { sent: { ...state.sent, [chatKey]: next } }
    }),
  settleSent: (chatKey, messageId, turn) =>
    set((state) => {
      const list = sentOf(state.sent, chatKey)
      if (!list.some((entry) => entry.id === messageId)) return state
      const next =
        turn.state === 'failed'
          ? list.filter((entry) => entry.id !== messageId)
          : list.map((entry) => (entry.id === messageId ? { ...entry, turn } : entry))
      return { sent: { ...state.sent, [chatKey]: next } }
    }),
}))
