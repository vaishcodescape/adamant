import type { PerformanceFinding, PerfImpact, RepositoryActivity } from '@adamant/desktop-contract'
import { useAgentRunStore } from '../../stores/composer/agent-run-store.ts'
import {
  queueOf,
  useMessageQueueStore,
  type QueuedMessage,
} from '../../stores/composer/message-queue-store.ts'

const IMPACT_RANK: Readonly<Record<PerfImpact, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

/**
 * The prompt that asks the agent to fix one finding. Its first line names the finding and its
 * place, so a fix already waiting in the queue can be recognised and not queued twice.
 */
export function performanceFixPrompt(finding: PerformanceFinding, baseSha: string | null): string {
  const location = `${finding.file}${finding.line ? `:${String(finding.line)}` : ''}`
  return [
    `Fix the performance issue "${finding.title}" in ${location}.`,
    `Impact: ${finding.impact} · ${finding.category} · ${finding.effort} fix${baseSha ? ` · found at ${baseSha.slice(0, 7)}` : ''}.`,
    finding.evidence ? `Why it is slow: ${finding.evidence}` : null,
    finding.fix ? `Suggested fix: ${finding.fix}` : null,
    'Check the code still does this before changing it. Keep the behaviour the same, run the tests that cover it, and say what got faster.',
  ]
    .filter((line): line is string => line !== null)
    .join('\n\n')
}

const headOf = (text: string): string => text.split('\n', 1)[0] ?? text

/** Whether a fix for this finding is already waiting in the chat's queue. */
export function isFixQueued(chatKey: string, finding: PerformanceFinding): boolean {
  const head = headOf(performanceFixPrompt(finding, null))
  return queueOf(useMessageQueueStore.getState().queues, chatKey).some(
    (message) => headOf(message.text) === head,
  )
}

/**
 * Queueing a fix is the person carrying on, so it lifts a hold the agent put on the queue after a
 * failed turn, as sending a prompt does: otherwise the new fix would sit behind the failed one
 * with nothing running. The failed prompt goes again under a new id (its old id is tied to the
 * finished run). A hold set by hand, or by Stop, is left for the person to lift with Resume.
 */
function enqueueFix(chatKey: string, text: string, selection: QueuedMessage['selection']): boolean {
  const { enqueue } = useMessageQueueStore.getState()
  return selection === undefined
    ? enqueue(chatKey, text, 'agent', [])
    : enqueue(chatKey, text, 'agent', [], selection)
}

function liftErrorHold(chatKey: string): void {
  const queue = useMessageQueueStore.getState()
  if (queue.paused[chatKey] !== true || queue.pauseReasons[chatKey] !== 'error') return
  const head = queueOf(queue.queues, chatKey)[0]
  const last = useAgentRunStore.getState().turns[chatKey]
  if (head !== undefined && last?.messageId === head.id && last.state !== 'running') {
    queue.renew(chatKey, head.id)
  }
  queue.setPaused(chatKey, false)
}

/**
 * Queues an agent fix for each finding not already waiting, worst impact first. Returns how many
 * were added; it stops early when the queue is full.
 */
export function queuePerformanceFixes(
  chatKey: string,
  findings: ReadonlyArray<PerformanceFinding>,
  baseSha: string | null,
  selection?: QueuedMessage['selection'],
): number {
  let added = 0
  const ranked = [...findings].sort((a, b) => IMPACT_RANK[a.impact] - IMPACT_RANK[b.impact])
  for (const finding of ranked) {
    if (isFixQueued(chatKey, finding)) continue
    if (!enqueueFix(chatKey, performanceFixPrompt(finding, baseSha), selection)) break
    added += 1
  }
  if (added > 0) liftErrorHold(chatKey)
  return added
}

type Check = RepositoryActivity['checks'][number]

/** The prompt that asks the agent to make a failing CI check pass again. */
export function checkFixPrompt(check: Check): string {
  return [
    `Fix the failing CI check "${check.name}" on ${check.branch ?? 'its branch'} (${check.sha.slice(0, 7)}).`,
    `Read the failed job's log first (${check.url}) and find the first real error before changing anything.`,
    'Make the smallest change that makes the check pass, run the same command locally, and say what was wrong.',
  ].join('\n\n')
}

/** Whether a fix for this check is already waiting in the chat's queue. */
export function isCheckFixQueued(chatKey: string, check: Check): boolean {
  const head = headOf(checkFixPrompt(check))
  return queueOf(useMessageQueueStore.getState().queues, chatKey).some(
    (message) => headOf(message.text) === head,
  )
}

/** Queues an agent fix for a failing check unless one is waiting. True when it was added. */
export function queueCheckFix(
  chatKey: string,
  check: Check,
  selection?: QueuedMessage['selection'],
): boolean {
  if (isCheckFixQueued(chatKey, check)) return false
  const added = enqueueFix(chatKey, checkFixPrompt(check), selection)
  if (added) liftErrorHold(chatKey)
  return added
}
