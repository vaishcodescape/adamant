import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type AgentMode,
  type AgentPromptContext,
  type AgentPromptHistoryTurn,
  type AgentPromptTurn,
} from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useAgentContextStore } from '@/stores/composer/agent-context-store'
import { draftAttachmentsOf, useComposerAttachmentStore } from '@/stores/composer/attachment-store'
import { sentOf, useAgentRunStore } from '@/stores/composer/agent-run-store'
import { drainAgentQueue } from '@/stores/composer/drain-agent-queue'
import {
  MAX_QUEUED_MESSAGES,
  queueOf,
  useMessageQueueStore,
  type QueuedMessage,
} from '@/stores/composer/message-queue-store'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import { findModel, effectiveEffort } from '@/lib/providers/model-catalog'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

const EMPTY_PROMPT = 'Write a prompt first.'
const QUEUE_FULL = `The queue holds ${MAX_QUEUED_MESSAGES} messages. Delete one first.`
const NO_FOLDER = 'Add a folder before asking the agent.'
const START_FAILED = 'The agent could not start this prompt.'
const STOP_FAILED = 'The agent could not be stopped.'

// One drain per chat, not per mounted composer: a queue keeps going while its chat is out of view,
// and a composer mounting again finds the loop already running instead of starting a second.
const draining = new Map<string, Promise<void>>()
const activePrompts = new Map<
  string,
  { folder: string; messageId: string; start: Promise<AgentPromptTurn> }
>()

function canStartHead(chatKey: string, fallback: string | null): boolean {
  const { queues } = useMessageQueueStore.getState()
  const head = queueOf(queues, chatKey)[0]
  return (
    head !== undefined &&
    (head.folderPath !== undefined || head.createFolder !== undefined || fallback !== null)
  )
}

function contextOf(chatKey: string): { context?: AgentPromptContext } {
  const context = useAgentContextStore.getState().contexts[chatKey]
  return context === undefined ? {} : { context }
}

/** The last few answered turns of this chat, so a follow-up such as "fix it" has something to mean. */
function recentHistory(
  chatKey: string,
  folder: string,
  exceptId: string,
): AgentPromptHistoryTurn[] {
  return sentOf(useAgentRunStore.getState().sent, chatKey)
    .filter(
      (entry) =>
        entry.folder === folder &&
        entry.id !== exceptId &&
        entry.turn.state === 'succeeded' &&
        entry.turn.summary !== null,
    )
    .slice(-4)
    .map((entry) => ({
      prompt: entry.text.slice(0, 2000),
      reply: (entry.turn.summary ?? '').slice(0, 4000),
    }))
}

/** The head of the queue when the agent already ran it and that turn ended without succeeding. */
function finishedHead(chatKey: string): { id: string; state: AgentPromptTurn['state'] } | null {
  const head = queueOf(useMessageQueueStore.getState().queues, chatKey)[0]
  const last = useAgentRunStore.getState().turns[chatKey]
  if (head === undefined || last?.messageId !== head.id) return null
  return last.state === 'running' || last.state === 'succeeded'
    ? null
    : { id: head.id, state: last.state }
}

/**
 * Reads a turn, trying again a couple of times: the repository host restarting for a moment
 * must not end a run that is still going on, which would hold the whole queue.
 */
async function readTurn(
  bridge: NonNullable<ReturnType<typeof desktopBridge>>,
  folder: string,
  messageId: string,
): Promise<AgentPromptTurn> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await bridge.getAgentPrompt(folder, messageId)
    } catch (error) {
      if (attempt >= 2) throw error
      await delay(1000)
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

/**
 * A prompt sent to a new worktree carries its own creation request while it waits in the queue.
 */
export function useAgentChat(
  chatKey: string,
  folderPath: string | null,
  options: { readonly createFolder?: (() => Promise<string>) | undefined } = {},
) {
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
  const modelList = useProviderModels(provider)
  const [sendError, setSendError] = useState<string | null>(null)
  // The message handed to the agent whose first answer has not come back yet.
  const [startingId, setStartingId] = useState<string | null>(null)
  const folderRef = useRef(folderPath)
  const runDrainRef = useRef<() => void>(() => undefined)

  useEffect(() => {
    folderRef.current = folderPath
  }, [folderPath])

  const runDrain = useCallback((): void => {
    const bridge = desktopBridge()
    if (!canStartHead(chatKey, folderRef.current) || bridge === null) return
    if (draining.has(chatKey)) return
    let turnFolder: string | null = null
    const getQueue = () => queueOf(useMessageQueueStore.getState().queues, chatKey)
    const isPaused = () => useMessageQueueStore.getState().paused[chatKey] ?? false
    const work = drainAgentQueue({
      getQueue,
      isPaused,
      remove: (id) => useMessageQueueStore.getState().remove(chatKey, id),
      // A failed or stopped turn holds the queue: what waits behind it should not run until the
      // person has seen how it ended and chosen to carry on.
      hold: (reason) => setPaused(chatKey, true, reason),
      start: async (message: QueuedMessage) => {
        turnFolder = null
        let folder = message.folderPath ?? folderRef.current
        let started: AgentPromptTurn
        try {
          if (message.createFolder !== undefined) {
            folder = await message.createFolder()
            useMessageQueueStore.getState().bindFolder(chatKey, message.id, folder)
            const head = getQueue()[0]
            if (isPaused() || head?.id !== message.id) return null
            // The queue item can be edited while its worktree is being created.
            message = head
          }
          if (folder === null) return null
          turnFolder = folder
          setStartingId(message.id)
          const start = bridge.startAgentPrompt({
            folderPath: folder,
            messageId: message.id,
            text: message.text,
            mode: message.mode,
            provider,
            access,
            ...message.selection,
            ...contextOf(chatKey),
            history: recentHistory(chatKey, folder, message.id),
            // Ids only: main keeps the files and decides what each id is.
            ...(message.attachments.length === 0
              ? {}
              : { attachments: message.attachments.map((attachment) => attachment.id) }),
          })
          activePrompts.set(chatKey, { folder, messageId: message.id, start })
          started = await start
        } catch (error) {
          if (turnFolder === null && (isPaused() || getQueue()[0]?.id !== message.id)) return null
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
        if (started.state === 'running' && started.messageId !== message.id) {
          activePrompts.delete(chatKey)
          setStartingId(null)
          return started
        }
        if (folder !== null) {
          recordSent(
            chatKey,
            { ...message, provider: message.selection?.provider ?? provider },
            started,
            folder,
          )
        }
        return started
      },
      get: async (messageId) => {
        let found: AgentPromptTurn
        try {
          if (turnFolder === null) throw new Error(START_FAILED)
          found = await readTurn(bridge, turnFolder, messageId)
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
        // A finished turn may have written files. The folder watch normally reports them; this
        // covers a folder main could not watch, so the changes list (and Undo all) is never
        // left behind the checkout.
        if (next.state !== 'running') {
          activePrompts.delete(chatKey)
          if (turnFolder !== null) {
            void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(turnFolder) })
          }
        }
        if (next.error !== null) setSendError(next.error)
        else setSendError(null)
      },
      delay,
    }).then(
      () => {
        if (draining.get(chatKey) !== work) return
        draining.delete(chatKey)
        // A prompt queued in the moment the loop saw an empty queue found it still running and
        // was turned away; look again now it is gone, or that prompt would wait for the next
        // change.
        if (!isPaused()) runDrainRef.current()
      },
      (error: unknown) => {
        // Not looked at again: a loop that threw would only throw the same way straight away.
        if (draining.get(chatKey) === work) draining.delete(chatKey)
        activePrompts.delete(chatKey)
        setSendError(bridgeMessage(error, START_FAILED))
      },
    )
    draining.set(chatKey, work)
  }, [access, chatKey, provider, recordSent, setPaused, setTurn, settleSent])

  useEffect(() => {
    runDrainRef.current = runDrain
  }, [runDrain])

  useEffect(() => {
    if (queueLength > 0 && !paused) runDrain()
  }, [folderPath, paused, queueLength, runDrain])

  const blockedReason = (draft: string): string | null => {
    if (folderPath === null && options.createFolder === undefined) return NO_FOLDER
    if (draft.trim().length === 0) return EMPTY_PROMPT
    if (queueLength >= MAX_QUEUED_MESSAGES) return QUEUE_FULL
    if (provider === 'openrouter' && useComposerStore.getState().models.openrouter === 'default')
      return 'Choose an OpenRouter model first.'
    return null
  }

  /**
   * A new prompt is the person carrying on, so it lifts a hold the agent put on the queue (a
   * failed or stopped turn), never one put on by hand. A failed prompt goes again first; a stopped
   * one is already in the transcript as stopped and is not run again.
   */
  const releaseHold = (followLoop = true): void => {
    const { paused, pauseReasons } = useMessageQueueStore.getState()
    const reason = pauseReasons[chatKey]
    if (paused[chatKey] !== true || reason === 'manual') return
    const head = finishedHead(chatKey)
    if (head?.state === 'cancelled') useMessageQueueStore.getState().remove(chatKey, head.id)
    else if (head !== null) renew(chatKey, head.id)
    setPaused(chatKey, false)
    // Stopped a moment ago: the loop following that turn may not have seen it end yet, and holds
    // the queue again when it does. Lift that hold too once it has.
    const following = reason === 'stopped' && followLoop ? draining.get(chatKey) : undefined
    void following?.then(() => {
      if (useMessageQueueStore.getState().pauseReasons[chatKey] !== 'stopped') return
      releaseHold(false)
      runDrain()
    })
  }

  const submit = (draft: string, mode: AgentMode, onSent: () => void): boolean => {
    const reason = blockedReason(draft)
    if (reason !== null) return false
    // The files on the draft go with the prompt, and the draft starts again without them.
    const attachments = draftAttachmentsOf(useComposerAttachmentStore.getState().drafts, chatKey)
    const choices = useComposerStore.getState()
    const model = choices.models[provider]
    const selectedEffort = effectiveEffort(findModel(modelList.models, model), choices.effort)
    if (
      !enqueue(
        chatKey,
        draft,
        mode,
        attachments,
        {
          provider,
          access,
          ...(model === 'default' ? {} : { model }),
          ...(provider === 'openrouter' && selectedEffort !== null
            ? { effort: selectedEffort }
            : {}),
        },
        folderPath ?? undefined,
        options.createFolder,
      )
    )
      return false
    useComposerAttachmentStore.getState().clear(chatKey)
    releaseHold()
    setSendError(null)
    onSent()
    runDrain()
    return true
  }

  /** Stops the running turn and holds the queue; Resume carries on with what is waiting. */
  const interrupt = async (): Promise<boolean> => {
    const bridge = desktopBridge()
    const active = activePrompts.get(chatKey)
    if (active === undefined) return true
    if (bridge === null) return false
    try {
      const started = await active.start.catch(() => null)
      if (started?.messageId !== active.messageId || started.state !== 'running') return true
      const stopped = await bridge.cancelAgentPrompt(active.folder, active.messageId)
      if (stopped.messageId !== null) settleSent(chatKey, stopped.messageId, stopped)
      if (activePrompts.get(chatKey) === active && stopped.messageId === active.messageId) {
        setTurn(chatKey, stopped)
      }
      return stopped.state !== 'running'
    } catch (error) {
      setSendError(bridgeMessage(error, STOP_FAILED))
      return false
    }
  }

  const stop = (): void => {
    // Held first, so the drain loop does not start the next prompt as this one ends.
    setPaused(chatKey, true, 'stopped')
    void interrupt()
  }

  /** Carries on: a prompt that failed or was stopped goes again under a new id, then the rest. */
  const resume = (): void => {
    const head = finishedHead(chatKey)
    if (head !== null) renew(chatKey, head.id)
    setSendError(null)
    setPaused(chatKey, false)
    runDrain()
  }

  /** Runs one waiting prompt next, stopping the running turn first when there is one. */
  const sendNow = (id: string): void => {
    const interrupted = activePrompts.get(chatKey)?.messageId ?? null
    void (async () => {
      if (interrupted !== null && interrupted !== id) {
        setPaused(chatKey, true, 'stopped')
        if (!(await interrupt())) return
        // The loop that was following the stopped turn ends on its next look; wait for it, or the
        // new one would be turned away as already running.
        await draining.get(chatKey)
        // The stopped prompt stays in the transcript as stopped. Left at the head of the queue it
        // would block everything behind it: its id is tied to the stopped run.
        useMessageQueueStore.getState().remove(chatKey, interrupted)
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
    pending: turn?.state === 'running' || startingId !== null,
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
