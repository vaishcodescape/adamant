import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  NOTIFICATION_BODY_LIMIT,
  NOTIFICATION_TITLE_LIMIT,
  NOTIFICATIONS_PER_MINUTE,
  admitNotification,
  notificationSettingsUrl,
  parseDesktopNotification,
} from '../../apps/desktop/src/main/notify.mts'

describe('parseDesktopNotification', () => {
  it('keeps a well-formed request as it is', () => {
    assert.deepEqual(
      parseDesktopNotification({
        title: 'Pull request needs review',
        body: 'adamant · 3f2a1bc is waiting for your review.',
        runId: 'run-1',
      }),
      {
        title: 'Pull request needs review',
        body: 'adamant · 3f2a1bc is waiting for your review.',
        runId: 'run-1',
      },
    )
  })

  it('caps the title and the body, ending a cut text in an ellipsis', () => {
    const parsed = parseDesktopNotification({
      title: 't'.repeat(500),
      body: 'b'.repeat(5000),
      runId: null,
    })
    assert.equal(Array.from(parsed.title).length, NOTIFICATION_TITLE_LIMIT)
    assert.equal(Array.from(parsed.body).length, NOTIFICATION_BODY_LIMIT)
    assert.ok(parsed.title.endsWith('…'))
    assert.ok(parsed.body.endsWith('…'))
  })

  it('never cuts inside a surrogate pair', () => {
    const parsed = parseDesktopNotification({ title: '😀'.repeat(200), body: '', runId: null })
    assert.equal(parsed.title, `${'😀'.repeat(NOTIFICATION_TITLE_LIMIT - 1)}…`)
  })

  it('turns line breaks and control characters into spaces', () => {
    const parsed = parseDesktopNotification({
      title: '  Heal\u0000 failed\r\n',
      body: 'line one\nline two\u001b[31m',
    })
    assert.equal(parsed.title, 'Heal failed')
    assert.equal(parsed.body, 'line one line two [31m')
    assert.equal(parsed.runId, null)
  })

  it('allows a notification with no body, and none with no title', () => {
    assert.equal(parseDesktopNotification({ title: 'Adamant' }).body, '')
    assert.equal(parseDesktopNotification({ title: 'Adamant', body: 7 }).body, '')
    assert.throws(() => parseDesktopNotification({ title: '   ', body: 'x' }), /title/)
    assert.throws(() => parseDesktopNotification({ body: 'x' }), /title/)
    assert.throws(() => parseDesktopNotification('Adamant'), /Invalid notification/)
    assert.throws(() => parseDesktopNotification(null), /Invalid notification/)
  })

  it('refuses a run id that is not one', () => {
    assert.throws(() => parseDesktopNotification({ title: 'x', runId: 12 }), /run id/)
    assert.throws(() => parseDesktopNotification({ title: 'x', runId: '' }), /run id/)
    assert.throws(() => parseDesktopNotification({ title: 'x', runId: 'r'.repeat(201) }), /run id/)
    assert.throws(() => parseDesktopNotification({ title: 'x', runId: { id: 'run-1' } }), /run id/)
  })
})

describe('admitNotification', () => {
  it('lets a notification through and remembers when', () => {
    assert.deepEqual(admitNotification([], 1_000), { allowed: true, shownAt: [1_000] })
  })

  it('refuses one more once a minute is full, and lets it through when the minute has passed', () => {
    let shownAt: number[] = []
    for (let index = 0; index < NOTIFICATIONS_PER_MINUTE; index += 1) {
      const admission = admitNotification(shownAt, 1_000 + index)
      assert.equal(admission.allowed, true)
      shownAt = admission.shownAt
    }
    const refused = admitNotification(shownAt, 2_000)
    assert.equal(refused.allowed, false)
    assert.equal(refused.shownAt.length, NOTIFICATIONS_PER_MINUTE)
    const later = admitNotification(refused.shownAt, 1_000 + 60_000 + NOTIFICATIONS_PER_MINUTE)
    assert.deepEqual(later, { allowed: true, shownAt: [later.shownAt[0] ?? 0] })
  })
})

describe('notificationSettingsUrl', () => {
  it('names the system page on macOS and Windows, and nothing elsewhere', () => {
    assert.match(notificationSettingsUrl('darwin') ?? '', /^x-apple\.systempreferences:/)
    assert.equal(notificationSettingsUrl('win32'), 'ms-settings:notifications')
    assert.equal(notificationSettingsUrl('linux'), null)
    assert.equal(notificationSettingsUrl('freebsd'), null)
  })
})
