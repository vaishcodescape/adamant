import { type AgentMode, type AgentPromptTurn } from '@adamant/desktop-contract'

export interface DrainQueuedMessage {
  readonly id: string
  readonly text: string
  readonly mode: AgentMode
}

const POLL_MS = 1500

export interface DrainAgentQueueDeps {
  getQueue: () => ReadonlyArray<DrainQueuedMessage>
  isPaused: () => boolean
  remove: (id: string) => void
  start: (message: DrainQueuedMessage) => Promise<AgentPromptTurn>
  get: (messageId: string) => Promise<AgentPromptTurn>
  onTurn: (turn: AgentPromptTurn) => void
  delay: (ms: number) => Promise<void>
  isCancelled: () => boolean
}

/**
 * Sends the head of one chat's queue, waits until that turn finishes, then continues. A failed
 * turn stays in the queue so it can be sent again; a succeeded one is removed.
 */
export async function drainAgentQueue(deps: DrainAgentQueueDeps): Promise<void> {
  while (!deps.isCancelled()) {
    if (deps.isPaused()) return
    const head = deps.getQueue()[0]
    if (head === undefined) return
    let turn = await deps.start(head)
    deps.onTurn(turn)
    while (!deps.isCancelled() && turn.state === 'running' && turn.messageId !== head.id) {
      await deps.delay(POLL_MS)
      turn = await deps.start(head)
      deps.onTurn(turn)
    }
    while (!deps.isCancelled() && turn.state === 'running' && turn.messageId === head.id) {
      await deps.delay(POLL_MS)
      turn = await deps.get(head.id)
      deps.onTurn(turn)
    }
    if (deps.isCancelled() || turn.state === 'running') return
    const stillHead = deps.getQueue()[0]
    if (turn.state === 'succeeded' && stillHead?.id === head.id) deps.remove(head.id)
    if (turn.state !== 'succeeded') return
  }
}
