import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { activityRunId } from '../../apps/desktop/src/renderer/lib/activity-run.ts'
import {
  activityRunId as mainActivityRunId,
  localHealActivityMessage,
} from '../../apps/desktop/src/main/heal-activity.mts'

describe('local heal activity', () => {
  it('puts the run id where the open heal refreshes from', () => {
    const message = localHealActivityMessage('run-1', {
      eventType: 'run.retrieved',
      payload: { stage: 'retrieve' },
    })
    assert.equal(message.type, 'audit:run.retrieved')
    assert.equal(message.id === 'run-1', false)
    assert.equal(activityRunId(message.data), 'run-1')
    assert.equal(mainActivityRunId(message.data), 'run-1')
    assert.equal(activityRunId({}), null)
  })
})
