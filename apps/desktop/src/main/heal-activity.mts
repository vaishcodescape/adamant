import { randomUUID } from 'node:crypto'
import { type ActivityMessage } from '@adamant/desktop-contract'

/**
 * A desktop heal's progress, in the same shape as the hosted activity stream.
 * The run id lives on `data`, which is what the open heal reads to refresh.
 */
export function localHealActivityMessage(
  runId: string,
  event: { eventType: string; payload: Record<string, unknown> },
): ActivityMessage {
  return {
    id: randomUUID(),
    type: `audit:${event.eventType}`,
    data: { runId, eventType: event.eventType, payload: event.payload },
  }
}

/** The run an activity message names, when it names one. */
export function activityRunId(data: Record<string, unknown>): string | null {
  const runId = data.runId
  return typeof runId === 'string' && runId.length > 0 ? runId : null
}
