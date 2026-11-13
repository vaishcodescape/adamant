import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const {
  ANNOUNCED_HEAL_LIMIT,
  EMPTY_ANNOUNCED_HEALS,
  HEAL_NOTIFICATIONS_PER_READING,
  healNotificationKind,
  planHealNotifications,
  readAnnouncedHeals,
  readHealNotificationSwitches,
} = await import(`${SRC}/lib/notifications/heal-notifications.ts`)

const ALL_ON = { review: true, failed: true, merged: true }
const SCOPE = 'live:user-1'
const heal = (runId: string, status: string) => ({ runId, status, title: `adamant · ${runId}` })

/** A session that has already taken its first reading of these heals. */
function settled(heals: ReturnType<typeof heal>[]) {
  return planHealNotifications({
    scope: SCOPE,
    record: EMPTY_ANNOUNCED_HEALS,
    heals,
    switches: ALL_ON,
    suppressed: false,
  }).record
}

function read(record: unknown, heals: ReturnType<typeof heal>[], overrides = {}) {
  return planHealNotifications({
    scope: SCOPE,
    record,
    heals,
    switches: ALL_ON,
    suppressed: false,
    ...overrides,
  })
}

describe('healNotificationKind', () => {
  it('names the three states that notify and nothing else', () => {
    assert.equal(healNotificationKind('awaiting_hitl'), 'review')
    assert.equal(healNotificationKind('failed'), 'failed')
    assert.equal(healNotificationKind('aborted'), 'failed')
    assert.equal(healNotificationKind('succeeded'), 'merged')
    for (const status of ['queued', 'running', 'publishing', 'report_only', 'changes_requested']) {
      assert.equal(healNotificationKind(status), null, status)
    }
  })
})

describe('planHealNotifications', () => {
  it('announces nothing on the first reading of a session, and remembers what it saw', () => {
    const plan = read(EMPTY_ANNOUNCED_HEALS, [
      heal('a', 'awaiting_hitl'),
      heal('b', 'failed'),
      heal('c', 'succeeded'),
      heal('d', 'running'),
    ])
    assert.deepEqual(plan.raise, [])
    assert.deepEqual(plan.record, {
      scope: SCOPE,
      announced: { a: 'review', b: 'failed', c: 'merged' },
    })
  })

  it('raises one notification when a heal comes to need review', () => {
    const before = settled([heal('a', 'running')])
    const plan = read(before, [heal('a', 'awaiting_hitl')])
    assert.deepEqual(plan.raise, [
      {
        runId: 'a',
        kind: 'review',
        title: 'Pull request needs review',
        body: 'adamant · a is waiting for your review.',
      },
    ])
    assert.equal(plan.record.announced.a, 'review')
  })

  it('never announces the same state of a heal twice', () => {
    const before = settled([heal('a', 'running')])
    const first = read(before, [heal('a', 'awaiting_hitl')])
    const again = read(first.record, [heal('a', 'awaiting_hitl')])
    assert.deepEqual(again.raise, [])
    // Nothing changed, so the record is handed back as it was and the store can skip a write.
    assert.equal(again.record, first.record)
  })

  it('announces each state a heal passes through', () => {
    const before = settled([heal('a', 'running')])
    const review = read(before, [heal('a', 'awaiting_hitl')])
    const merged = read(review.record, [heal('a', 'succeeded')])
    assert.deepEqual(
      merged.raise.map((notification: { title: string }) => notification.title),
      ['Pull request merged'],
    )
  })

  it('announces a second review of the same heal once it has gone back to work', () => {
    const before = settled([heal('a', 'awaiting_hitl')])
    const working = read(before, [heal('a', 'changes_requested')])
    assert.deepEqual(working.raise, [])
    assert.equal(working.record.announced.a, undefined)
    const review = read(working.record, [heal('a', 'awaiting_hitl')])
    assert.equal(review.raise.length, 1)
  })

  it('says aborted for a heal that was stopped, and failed for one that gave up', () => {
    const before = settled([heal('a', 'running'), heal('b', 'running')])
    const plan = read(before, [heal('a', 'aborted'), heal('b', 'failed')])
    assert.deepEqual(
      plan.raise.map((notification: { title: string }) => notification.title),
      ['Heal aborted', 'Heal failed'],
    )
  })

  it('raises nothing for a kind that is switched off, and does not bring it back later', () => {
    const before = settled([heal('a', 'running')])
    const off = read(before, [heal('a', 'succeeded')], {
      switches: { ...ALL_ON, merged: false },
    })
    assert.deepEqual(off.raise, [])
    const on = read(off.record, [heal('a', 'succeeded')])
    assert.deepEqual(on.raise, [])
  })

  it('raises nothing while suppressed, and does not bring it back when the window loses focus', () => {
    const before = settled([heal('a', 'running')])
    const focused = read(before, [heal('a', 'failed')], { suppressed: true })
    assert.deepEqual(focused.raise, [])
    const background = read(focused.record, [heal('a', 'failed')])
    assert.deepEqual(background.raise, [])
  })

  it('announces a heal first seen after the session started, already in a notifiable state', () => {
    const before = settled([heal('a', 'running')])
    const plan = read(before, [heal('b', 'failed'), heal('a', 'running')])
    assert.deepEqual(
      plan.raise.map((notification: { runId: string }) => notification.runId),
      ['b'],
    )
  })

  it('starts over, silently, for another account', () => {
    const before = settled([heal('a', 'running')])
    const plan = planHealNotifications({
      scope: 'live:user-2',
      record: before,
      heals: [heal('z', 'failed')],
      switches: ALL_ON,
      suppressed: false,
    })
    assert.deepEqual(plan.raise, [])
    assert.deepEqual(plan.record, { scope: 'live:user-2', announced: { z: 'failed' } })
  })

  it('keeps a burst to a few notifications and still records every heal', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const before = settled(ids.map((id) => heal(id, 'running')))
    const plan = read(
      before,
      ids.map((id) => heal(id, 'succeeded')),
    )
    assert.equal(plan.raise.length, HEAL_NOTIFICATIONS_PER_READING)
    assert.deepEqual(Object.keys(plan.record.announced).sort(), ids)
    assert.deepEqual(
      read(
        plan.record,
        ids.map((id) => heal(id, 'succeeded')),
      ).raise,
      [],
    )
  })

  it('keeps what it knows about a heal the list no longer carries', () => {
    const before = settled([heal('a', 'succeeded'), heal('b', 'running')])
    const plan = read(before, [heal('b', 'running')])
    assert.equal(plan.record.announced.a, 'merged')
  })

  it('forgets the oldest records past the cap', () => {
    const many = Array.from({ length: ANNOUNCED_HEAL_LIMIT + 5 }, (_unused, index) =>
      heal(`run-${index}`, 'succeeded'),
    )
    const record = settled(many)
    const kept = Object.keys(record.announced)
    assert.equal(kept.length, ANNOUNCED_HEAL_LIMIT)
    assert.equal(kept[0], 'run-5')
    assert.equal(kept.at(-1), `run-${ANNOUNCED_HEAL_LIMIT + 4}`)
  })
})

describe('reading the saved file back', () => {
  it('defaults every switch to on, and keeps only booleans', () => {
    assert.deepEqual(readHealNotificationSwitches(undefined), ALL_ON)
    assert.deepEqual(readHealNotificationSwitches({ review: false, failed: 'no', merged: 0 }), {
      review: false,
      failed: true,
      merged: true,
    })
  })

  it('keeps only known kinds under a scope', () => {
    assert.deepEqual(readAnnouncedHeals('nonsense'), EMPTY_ANNOUNCED_HEALS)
    assert.deepEqual(readAnnouncedHeals({ announced: { a: 'review' } }), EMPTY_ANNOUNCED_HEALS)
    assert.deepEqual(
      readAnnouncedHeals({
        scope: SCOPE,
        announced: { a: 'review', b: 'exploded', c: 7, d: 'merged' },
      }),
      { scope: SCOPE, announced: { a: 'review', d: 'merged' } },
    )
  })
})
