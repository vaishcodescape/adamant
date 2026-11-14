import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type AgentMode,
  type AgentPromptContext,
  type AgentPromptHistoryTurn,
  type AgentPromptTurn,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useAgentContextStore } from '@/stores/composer/agent-context-store'
import { sentOf, useAgentRunStore } from '@/stores/composer/agent-run-store'
import { drainAgentQueue } from '@/stores/composer/drain-agent-queue'
import {
  MAX_QUEUED_MESSAGES,
  queueOf,
  useMessageQueueStore,
  type QueuedMessage,
} from '@/stores/composer/message-queue-store'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

const EMPTY_PROMPT = 'Write a prompt first.'
const QUEUE_FULL = `The queue holds ${MAX_QUEUED_MESSAGES} messages. Delete one first.`
const NO_FOLDER = 'Add a folder before asking the agent.'
const START_FAILED = 'The agent could not start this prompt.'
const STOP_FAILED = 'The agent could not be stopped.'

const draining = new Map<string, Promise<void>>()

function contextOf(chatKey: string): { context?: AgentPromptContext } {
  const context = useAgentContextStore.getState().contexts[chatKey]
  return context === undefined ? {} : { context }
}

/** The last few answered turns of this chat, so a follow-up such as "fix it" has something to mean. */
function recentHistory(chatKey: string, exceptId: string): AgentPromptHistoryTurn[] {
  return sentOf(useAgentRunStore.getState().sent, chatKey)
    .filter(
      (entry) =>
        entry.id !== exceptId && entry.turn.state === 'succeeded' && entry.turn.summary !== null,
    )
    .slice(-4)
    .map((entry) => ({
      prompt: entry.text.slice(0, 2000),
      reply: (entry.turn.summary ?? '').slice(0, 4000),
    }))
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

/**
 * `folderPending`: the folder does not exist yet but is being made for this prompt (a worktree
 * created on send). A prompt may be queued meanwhile; it runs once `folderPath` is set.
 */
export function useAgentChat(
  chatKey: string,
  folderPath: string | null,
  options: { readonly folderPending?: boolean } = {},
) {
  const folderPending = options.folderPending === true
  const enqueue = useMessageQueueStore((state) => state.enqueue)
  const promote = useMessageQueueStore((state) => state.promote)
  const renew = useMessageQueueStore((state) => state.renew)
  const setPaused = useMessageQueueStore((state) => state.setPaused)
  const queueLength = useMessageQueueStore((state) => queueOf(state.queues, chatKey).length)
  const paused = useMessageQueueStore((state) => state.paused[chatKey] ?? false)
  const pauseReason = useMessageQueueStore((state) => state.pauseReasons[chatKey] ?? null)
  const turn = useAgentRunStore((state) => state.turns[chatKey])
  const setTurn = useAgentRunStore((state) => state.setTurn)
  const recordSent = useAgentRunStore((state) => state.recordSent)
  const settleSent = useAgentRunStore((state) => state.settleSent)
  const access = useComposerStore((state) => state.access)
  const chosenProvider = useComposerStore((state) => state.provider)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  const [sendError, setSendError] = useState<string | null>(null)
  // The message handed to the agent whose first answer has not come back yet.
  const [startingId, setStartingId] = useState<string | null>(null)
  const folderRef = useRef(folderPath)
  const cancelled = useRef(false)

  useEffect(() => {
    folderRef.current = folderPath
  }, [folderPath])

  const runDrain = useCallback((): void => {
    const folder = folderRef.current
    const bridge = desktopBridge()
    if (folder === null || bridge === null) return
    if (draining.has(chatKey)) return
    cancelled.current = false
    const work = drainAgentQueue({
      getQueue: () => queueOf(useMessageQueueStore.getState().queues, chatKey),
      isPaused: () => useMessageQueueStore.getState().paused[chatKey] ?? false,
      remove: (id) => useMessageQueueStore.getState().remove(chatKey, id),
      start: async (message: QueuedMessage) => {
        setStartingId(message.id)
        let started: AgentPromptTurn
        try {
          started = await bridge.startAgentPrompt({
            folderPath: folder,
            messageId: message.id,
            text: message.text,
            mode: message.mode,
            provider,
            access,
            ...contextOf(chatKey),
            history: recentHistory(chatKey, message.id),
          })
        } catch (error) {
          started = {
            state: 'failed',
            runId: null,
            messageId: message.id,
            summary: null,
            patch: null,
            error: bridgeMessage(error, START_FAILED),
            steps: [],
            plan: null,
          }
        }
        recordSent(chatKey, { ...message, provider }, started, folder)
        return started
      },
      get: async (messageId) => {
        let found: AgentPromptTurn
        try {
          found = await bridge.getAgentPrompt(folder, messageId)
        } catch (error) {
          found = {
            state: 'failed',
            runId: null,
            messageId,
            summary: null,
            patch: null,
            error: bridgeMessage(error, START_FAILED),
            steps: [],
            plan: null,
          }
        }
        settleSent(chatKey, messageId, found)
        return found
      },
      onTurn: (next) => {
        setStartingId(null)
        setTurn(chatKey, next)
        // A failed turn holds the queue, as a stopped one does: what waits behind it should not
        // run until the person has seen the failure and chosen to carry on.
        if (next.state === 'failed') setPaused(chatKey, true, 'error')
        if (next.error !== null) setSendError(next.error)
        else setSendError(null)
      },
      delay,
      isCancelled: () => cancelled.current,
    }).finally(() => {
      if (draining.get(chatKey) === work) draining.delete(chatKey)
    })
    draining.set(chatKey, work)
  }, [access, chatKey, provider, recordSent, setPaused, setTurn, settleSent])

  useEffect(() => {
    cancelled.current = false
    return () => {
      cancelled.current = true
    }
  }, [chatKey])

  useEffect(() => {
    if (queueLength > 0 && !paused && folderPath !== null) runDrain()
  }, [folderPath, paused, queueLength, runDrain])

  const blockedReason = (draft: string): string | null => {
    if (folderPath === null && !folderPending) return NO_FOLDER
    if (draft.trim().length === 0) return EMPTY_PROMPT
    if (queueLength >= MAX_QUEUED_MESSAGES) return QUEUE_FULL
    return null
  }

  const submit = (draft: string, mode: AgentMode, onSent: () => void): boolean => {
    const reason = blockedReason(draft)
    if (reason !== null) return false
    if (!enqueue(chatKey, draft, mode)) return false
    setSendError(null)
    onSent()
    runDrain()
    return true
  }

  /** Stops the running turn and holds the queue; Resume carries on with what is waiting. */
  const interrupt = async (): Promise<void> => {
    const folder = folderRef.current
    const bridge = desktopBridge()
    if (folder === null || bridge === null) return
    try {
      const stopped = await bridge.cancelAgentPrompt(folder)
      setTurn(chatKey, stopped)
      if (stopped.messageId !== null) settleSent(chatKey, stopped.messageId, stopped)
    } catch (error) {
      setSendError(bridgeMessage(error, STOP_FAILED))
    }
  }

  const stop = (): void => {
    // Held first, so the drain loop does not start the next prompt as this one ends.
    setPaused(chatKey, true, 'stopped')
    void interrupt()
  }

  /** Carries on: a prompt that failed or was stopped goes again under a new id, then the rest. */
  const resume = (): void => {
    const head = queueOf(useMessageQueueStore.getState().queues, chatKey)[0]
    const last = useAgentRunStore.getState().turns[chatKey]
    if (
      head !== undefined &&
      last?.messageId === head.id &&
      (last.state === 'failed' || last.state === 'cancelled')
    ) {
      renew(chatKey, head.id)
    }
    setSendError(null)
    setPaused(chatKey, false)
    runDrain()
  }

  /** Runs one waiting prompt next, stopping the running turn first when there is one. */
  const sendNow = (id: string): void => {
    const interrupted = turn?.state === 'running'
    void (async () => {
      if (interrupted) {
        await interrupt()
        // The loop that was following the stopped turn ends on its next look; wait for it, or the
        // new one would be turned away as already running.
        await draining.get(chatKey)
      }
      promote(chatKey, id)
      setPaused(chatKey, false)
      setSendError(null)
      runDrain()
    })()
  }

  /**
   * Queues the draft and runs it next, stopping the turn in progress. Enter still waits its
   * turn; this is the other key, for when the running turn should make way.
   */
  const steer = (draft: string, mode: AgentMode, onSent: () => void): boolean => {
    if (!submit(draft, mode, onSent)) return false
    const last = queueOf(useMessageQueueStore.getState().queues, chatKey).at(-1)
    if (last !== undefined) sendNow(last.id)
    return true
  }

  return {
    blockedReason,
    pending: turn?.state === 'running',
    /** What the agent is on right now, for the line over the composer. */
    workingLabel: turn?.state === 'running' ? 'Channeling' : null,
    runningId: turn?.state === 'running' ? (turn.messageId ?? startingId) : startingId,
    sendError,
    turn,
    submit,
    steer,
    sendNow,
    stop,
    resume,
    pauseReason,
  }
}
