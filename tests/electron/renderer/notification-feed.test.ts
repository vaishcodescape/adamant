import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { notificationFeed, RECENT_LIMIT } = await import(
  `${SRC}/lib/notifications/notification-feed.ts`
)

const heal = (runId: string, status: string, updatedAt: string) => ({
  runId,
  repositoryId: 'repo-1',
  sourceSha: 'abc1234',
  status,
  createdAt: '2026-11-10T08:00:00.000Z',
  updatedAt,
  title: `adamant · ${runId}`,
})

function directory(entries: ReturnType<typeof heal>[]) {
  return {
    order: entries.map((entry) => entry.runId),
    heals: Object.fromEntries(entries.map((entry) => [entry.runId, entry])),
  }
}

describe('notification feed', () => {
  it('puts reviews and unseen failures under Needs attention, newest first', () => {
    const { order, heals } = directory([
      heal('review', 'awaiting_hitl', '2026-11-11T09:00:00.000Z'),
      heal('failed', 'failed', '2026-11-11T10:00:00.000Z'),
      heal('merged', 'succeeded', '2026-11-11T11:00:00.000Z'),
      heal('working', 'running', '2026-11-11T12:00:00.000Z'),
    ])
    const feed = notificationFeed(order, heals, {})
    assert.deepEqual(
      feed.needsAttention.map((item: { runId: string }) => item.runId),
      ['failed', 'review'],
    )
    assert.deepEqual(
      feed.recent.map((item: { runId: string }) => item.runId),
      ['merged'],
    )
    assert.equal(feed.unreadCount, 3)
  })

  it('moves a failure to Recent once it is looked at, and leaves a review waiting', () => {
    const { order, heals } = directory([
      heal('review', 'awaiting_hitl', '2026-11-11T09:00:00.000Z'),
      heal('failed', 'aborted', '2026-11-11T10:00:00.000Z'),
    ])
    const seen = {
      review: '2026-11-11T09:30:00.000Z',
      failed: '2026-11-11T10:30:00.000Z',
    }
    const feed = notificationFeed(order, heals, seen)
    assert.deepEqual(
      feed.needsAttention.map((item: { runId: string }) => item.runId),
      ['review'],
    )
    assert.equal(feed.recent[0]?.heading, 'Heal aborted')
    assert.equal(feed.recent[0]?.unread, false)
    assert.equal(feed.unreadCount, 1)
    assert.deepEqual(feed.markableRunIds, [])
  })

  it('offers every unread row but a review to Mark all read', () => {
    const { order, heals } = directory([
      heal('review', 'awaiting_hitl', '2026-11-11T09:00:00.000Z'),
      heal('merged', 'succeeded', '2026-11-11T11:00:00.000Z'),
    ])
    assert.deepEqual(notificationFeed(order, heals, {}).markableRunIds, ['merged'])
  })

  it('keeps Recent to its limit', () => {
    const entries = Array.from({ length: RECENT_LIMIT + 5 }, (_, index) =>
      heal(`run-${index}`, 'succeeded', new Date(Date.UTC(2026, 10, 1, index)).toISOString()),
    )
    const { order, heals } = directory(entries)
    assert.equal(notificationFeed(order, heals, {}).recent.length, RECENT_LIMIT)
  })
})
