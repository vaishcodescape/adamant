import { type AgentMode, type AgentPromptTurn } from '@adamant/desktop-contract'

export interface DrainQueuedMessage {
  readonly id: string
  readonly text: string
  readonly mode: AgentMode
}

const POLL_MS = 1500

/** Why the drain held the queue: the head's turn failed, or it was stopped. */
export type DrainHold = 'error' | 'stopped'

export interface DrainAgentQueueDeps<Message extends DrainQueuedMessage = DrainQueuedMessage> {
  getQueue: () => ReadonlyArray<Message>
  isPaused: () => boolean
  remove: (id: string) => void
  /** Holds the queue after the head ended without succeeding, so it shows Resume. */
  hold: (reason: DrainHold) => void
  start: (message: Message) => Promise<AgentPromptTurn | null>
  get: (messageId: string) => Promise<AgentPromptTurn>
  onTurn: (turn: AgentPromptTurn) => void
  delay: (ms: number) => Promise<void>
}

/**
 * Sends the head of one chat's queue, waits until that turn finishes, then continues. A turn that
 * succeeded is removed; one that ended any other way stays and holds the queue. It is never left
 * to sit unsent: its id is tied to that finished run, so sending it again as it is would only be
 * answered with the same ending.
 */
export async function drainAgentQueue<Message extends DrainQueuedMessage>(
  deps: DrainAgentQueueDeps<Message>,
): Promise<void> {
  for (;;) {
    if (deps.isPaused()) return
    const head = deps.getQueue()[0]
    if (head === undefined) return
    let turn = await deps.start(head)
    if (turn === null) return
    if (turn.state === 'running' && turn.messageId !== head.id) {
      await deps.delay(POLL_MS)
      // The folder was busy, so this prompt has not started. Re-read the queue before retrying.
      continue
    }
    deps.onTurn(turn)
    while (turn.state === 'running') {
      await deps.delay(POLL_MS)
      turn = await deps.get(head.id)
      deps.onTurn(turn)
    }
    if (turn.state !== 'succeeded') {
      if (!deps.isPaused()) deps.hold(turn.state === 'cancelled' ? 'stopped' : 'error')
      return
    }
    // By id, not position: the queue may have been reordered while it ran.
    deps.remove(head.id)
  }
}
