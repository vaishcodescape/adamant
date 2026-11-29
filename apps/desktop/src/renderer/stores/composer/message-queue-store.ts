import { create } from 'zustand'
import {
  type AgentAttachment,
  type AgentMode,
  type AgentPromptRequest,
} from '@adamant/desktop-contract'

/** The chat key for Home's prompt; a workspace's chat is keyed by its workspace key. */
export const HOME_CHAT_KEY = 'home'

// More than anyone lines up by hand; past it a send is refused rather than growing without end.
export const MAX_QUEUED_MESSAGES = 50

export interface QueuedMessage {
  readonly selection?: Pick<AgentPromptRequest, 'provider' | 'model' | 'effort' | 'access'>
  readonly folderPath?: string
  readonly createFolder?: () => Promise<string>
  readonly id: string
  readonly text: string
  /** The mode it was sent in; changing the composer's mode later does not change it. */
  readonly mode: AgentMode
  /** The files attached when it was sent. Editing the text keeps them. */
  readonly attachments: ReadonlyArray<AgentAttachment>
}

type Queues = Readonly<Record<string, ReadonlyArray<QueuedMessage>>>

/** Why a queue is held: by hand, after a turn failed, or after the running turn was stopped. */
export type PauseReason = 'manual' | 'error' | 'stopped'

/**
 * Prompts sent while the agent cannot take them, per chat, in the order they will run. Kept in
 * memory like Home's drafts: a queue survives switching tabs and is gone when the app quits.
 */
interface MessageQueueState {
  readonly queues: Queues
  /** Chats whose queue is held: nothing leaves it until it is resumed. */
  readonly paused: Readonly<Record<string, boolean>>
  /** The reason each held queue is held; absent for a queue that is not paused. */
  readonly pauseReasons: Readonly<Record<string, PauseReason>>
  /** Adds a prompt at the end. False when it is blank or the queue is full. */
  readonly enqueue: (
    chatKey: string,
    text: string,
    mode: AgentMode,
    attachments?: ReadonlyArray<AgentAttachment>,
    selection?: QueuedMessage['selection'],
    folderPath?: string,
    createFolder?: QueuedMessage['createFolder'],
  ) => boolean
  readonly bindFolder: (chatKey: string, id: string, folderPath: string) => void
  readonly update: (chatKey: string, id: string, text: string) => void
  readonly remove: (chatKey: string, id: string) => void
  /** Moves one prompt to where another is, as a drag drops it. */
  readonly move: (chatKey: string, id: string, overId: string) => void
  /** Puts one prompt at the front so Send now runs it next. */
  readonly promote: (chatKey: string, id: string) => void
  readonly setPaused: (chatKey: string, paused: boolean, reason?: PauseReason) => void
  /**
   * Gives a prompt a new id, keeping its place. A prompt the agent already ran under its old id
   * (and failed or was stopped on) would otherwise be answered with that same finished run.
   */
  readonly renew: (chatKey: string, id: string) => void
}

const EMPTY: ReadonlyArray<QueuedMessage> = []

export function queueOf(queues: Queues, chatKey: string): ReadonlyArray<QueuedMessage> {
  return Object.hasOwn(queues, chatKey) ? (queues[chatKey] ?? EMPTY) : EMPTY
}

function without<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([id]) => id !== key))
}

function withQueue(queues: Queues, chatKey: string, queue: ReadonlyArray<QueuedMessage>): Queues {
  return queue.length > 0 ? { ...queues, [chatKey]: queue } : without(queues, chatKey)
}

/** Moves the item with `id` to the index of `overId`; unknown ids leave the list as it was. */
export function moveQueued(
  queue: ReadonlyArray<QueuedMessage>,
  id: string,
  overId: string,
): ReadonlyArray<QueuedMessage> {
  const from = queue.findIndex((message) => message.id === id)
  const to = queue.findIndex((message) => message.id === overId)
  if (from === -1 || to === -1 || from === to) return queue
  const next = [...queue]
  const [moved] = next.splice(from, 1)
  if (moved === undefined) return queue
  next.splice(to, 0, moved)
  return next
}

export const useMessageQueueStore = create<MessageQueueState>((set, get) => ({
  queues: {},
  paused: {},
  pauseReasons: {},
  enqueue: (chatKey, text, mode, attachments = [], selection, folderPath, createFolder) => {
    const trimmed = text.trim()
    const queue = queueOf(get().queues, chatKey)
    if (trimmed.length === 0 || queue.length >= MAX_QUEUED_MESSAGES) return false
    const message: QueuedMessage = {
      id: crypto.randomUUID(),
      text: trimmed,
      mode,
      attachments,
      ...(selection ? { selection } : {}),
      ...(folderPath === undefined ? {} : { folderPath }),
      ...(createFolder === undefined ? {} : { createFolder }),
    }
    set((state) => ({ queues: withQueue(state.queues, chatKey, [...queue, message]) }))
    return true
  },
  bindFolder: (chatKey, id, folderPath) =>
    set((state) => ({
      queues: withQueue(
        state.queues,
        chatKey,
        queueOf(state.queues, chatKey).map((message) => {
          if (message.id !== id) return message
          const { createFolder, ...bound } = message
          if (createFolder === undefined) return message
          return { ...bound, folderPath }
        }),
      ),
    })),
  update: (chatKey, id, text) => {
    const trimmed = text.trim()
    if (trimmed.length === 0) return
    set((state) => ({
      queues: withQueue(
        state.queues,
        chatKey,
        queueOf(state.queues, chatKey).map((message) =>
          message.id === id ? { ...message, text: trimmed } : message,
        ),
      ),
    }))
  },
  remove: (chatKey, id) =>
    set((state) => ({
      queues: withQueue(
        state.queues,
        chatKey,
        queueOf(state.queues, chatKey).filter((message) => message.id !== id),
      ),
    })),
  move: (chatKey, id, overId) =>
    set((state) => {
      const queue = queueOf(state.queues, chatKey)
      const moved = moveQueued(queue, id, overId)
      return moved === queue ? state : { queues: withQueue(state.queues, chatKey, moved) }
    }),
  promote: (chatKey, id) =>
    set((state) => {
      const queue = queueOf(state.queues, chatKey)
      const from = queue.findIndex((message) => message.id === id)
      if (from <= 0) return state
      const next = [...queue]
      const [moved] = next.splice(from, 1)
      if (moved === undefined) return state
      next.unshift(moved)
      return { queues: withQueue(state.queues, chatKey, next) }
    }),
  setPaused: (chatKey, paused, reason = 'manual') =>
    set((state) => {
      if ((state.paused[chatKey] ?? false) === paused && !paused) return state
      return paused
        ? {
            paused: { ...state.paused, [chatKey]: true },
            pauseReasons: { ...state.pauseReasons, [chatKey]: reason },
          }
        : {
            paused: without(state.paused, chatKey),
            pauseReasons: without(state.pauseReasons, chatKey),
          }
    }),
  renew: (chatKey, id) =>
    set((state) => ({
      queues: withQueue(
        state.queues,
        chatKey,
        queueOf(state.queues, chatKey).map((message) =>
          message.id === id ? { ...message, id: crypto.randomUUID() } : message,
        ),
      ),
    })),
}))
