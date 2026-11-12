import { useCallback, useEffect, useRef, useState } from 'react'
import { type AgentMode, type AgentPromptTurn } from '@adamant/shared'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useAgentRunStore } from '@/stores/composer/agent-run-store'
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

const draining = new Map<string, Promise<void>>()

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function useAgentChat(chatKey: string, folderPath: string | null) {
  const enqueue = useMessageQueueStore((state) => state.enqueue)
  const promote = useMessageQueueStore((state) => state.promote)
  const setPaused = useMessageQueueStore((state) => state.setPaused)
  const queueLength = useMessageQueueStore((state) => queueOf(state.queues, chatKey).length)
  const paused = useMessageQueueStore((state) => state.paused[chatKey] ?? false)
  const turn = useAgentRunStore((state) => state.turns[chatKey])
  const setTurn = useAgentRunStore((state) => state.setTurn)
  const access = useComposerStore((state) => state.access)
  const chosenProvider = useComposerStore((state) => state.provider)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  const [sendError, setSendError] = useState<string | null>(null)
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
        try {
          return await bridge.startAgentPrompt({
            folderPath: folder,
            messageId: message.id,
            text: message.text,
            mode: message.mode,
            provider,
            access,
          })
        } catch (error) {
          const failed: AgentPromptTurn = {
            state: 'failed',
            runId: null,
            messageId: message.id,
            summary: null,
            patch: null,
            error: bridgeMessage(error, START_FAILED),
          }
          return failed
        }
      },
      get: async (messageId) => {
        try {
          return await bridge.getAgentPrompt(folder, messageId)
        } catch (error) {
          return {
            state: 'failed',
            runId: null,
            messageId,
            summary: null,
            patch: null,
            error: bridgeMessage(error, START_FAILED),
          }
        }
      },
      onTurn: (next) => {
        setTurn(chatKey, next)
        if (next.error !== null) setSendError(next.error)
        else setSendError(null)
      },
      delay,
      isCancelled: () => cancelled.current,
    }).finally(() => {
      if (draining.get(chatKey) === work) draining.delete(chatKey)
    })
    draining.set(chatKey, work)
  }, [access, chatKey, provider, setTurn])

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
    if (folderPath === null) return NO_FOLDER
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

  const sendNow = (id: string): void => {
    promote(chatKey, id)
    setPaused(chatKey, false)
    setSendError(null)
    runDrain()
  }

  return {
    blockedReason,
    pending: turn?.state === 'running',
    runningId: turn?.state === 'running' ? turn.messageId : null,
    sendError,
    turn,
    submit,
    sendNow,
  }
}
