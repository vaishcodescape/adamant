import { create } from 'zustand'
import { type AgentAttachment } from '@adamant/desktop-contract'

type Drafts = Readonly<Record<string, ReadonlyArray<AgentAttachment>>>

/**
 * The files attached to the prompt being written, per chat. Like the draft text they are kept in
 * memory: they survive switching tabs and are gone when the app quits. Sending moves them onto
 * the queued message.
 */
interface ComposerAttachmentState {
  readonly drafts: Drafts
  /** How many files are still being handed to main, per chat, for the tray's waiting state. */
  readonly adding: Readonly<Record<string, number>>
  readonly add: (chatKey: string, attachments: ReadonlyArray<AgentAttachment>) => void
  readonly remove: (chatKey: string, id: string) => void
  readonly clear: (chatKey: string) => void
  readonly setAdding: (chatKey: string, delta: number) => void
}

const NONE: ReadonlyArray<AgentAttachment> = []

export function draftAttachmentsOf(
  drafts: Drafts,
  chatKey: string,
): ReadonlyArray<AgentAttachment> {
  return Object.hasOwn(drafts, chatKey) ? (drafts[chatKey] ?? NONE) : NONE
}

export const useComposerAttachmentStore = create<ComposerAttachmentState>((set) => ({
  drafts: {},
  adding: {},
  add: (chatKey, attachments) =>
    set((state) => {
      if (attachments.length === 0) return state
      const held = draftAttachmentsOf(state.drafts, chatKey)
      const fresh = attachments.filter((next) => !held.some((entry) => entry.id === next.id))
      return { drafts: { ...state.drafts, [chatKey]: [...held, ...fresh] } }
    }),
  remove: (chatKey, id) =>
    set((state) => ({
      drafts: {
        ...state.drafts,
        [chatKey]: draftAttachmentsOf(state.drafts, chatKey).filter((entry) => entry.id !== id),
      },
    })),
  clear: (chatKey) =>
    set((state) =>
      draftAttachmentsOf(state.drafts, chatKey).length === 0
        ? state
        : { drafts: { ...state.drafts, [chatKey]: NONE } },
    ),
  setAdding: (chatKey, delta) =>
    set((state) => ({
      adding: {
        ...state.adding,
        [chatKey]: Math.max(
          0,
          (Object.hasOwn(state.adding, chatKey) ? (state.adding[chatKey] ?? 0) : 0) + delta,
        ),
      },
    })),
}))
