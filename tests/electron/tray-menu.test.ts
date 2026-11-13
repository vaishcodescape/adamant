import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EMPTY_TRAY_STATE,
  parseTrayState,
  trayIconFile,
  trayMenuItems,
  trayTooltip,
  type TrayMenuItem,
} from '../../apps/desktop/src/main/tray-menu.mts'

const heal = (n: number) => ({ runId: `run-${n}`, title: `repo · sha${n}`, subtitle: 'Running' })
const signedIn = {
  heals: [1, 2, 3, 4, 5, 6, 7].map(heal),
  indicator: 'attention',
  needsYouCount: 2,
  auth: 'signed-in',
  account: 'octocat (octo@example.com)',
  statusLine: 'API localhost:8787 · 41ms',
}

const labels = (items: TrayMenuItem[]): string[] =>
  items.map((item) => (item.type === 'separator' ? '---' : item.label))
const find = (items: TrayMenuItem[], label: string) => {
  const hit = items.find((item) => item.type === 'item' && item.label === label)
  assert.ok(hit !== undefined && hit.type === 'item', `no item "${label}"`)
  return hit
}

describe('parseTrayState', () => {
  it('keeps a well-formed state', () => {
    assert.deepEqual(parseTrayState(signedIn), signedIn)
  })

  it('falls back field by field instead of throwing on what a renderer could send', () => {
    assert.deepEqual(parseTrayState(null), EMPTY_TRAY_STATE)
    assert.deepEqual(parseTrayState('menu'), EMPTY_TRAY_STATE)
    const parsed = parseTrayState({
      heals: [heal(1), { runId: 7 }, null, { runId: 'run-2', title: '' }],
      indicator: 'on-fire',
      needsYouCount: -3,
      auth: 'root',
      account: 'someone',
      statusLine: 42,
    })
    assert.deepEqual(parsed.heals, [heal(1)])
    assert.deepEqual(
      [parsed.indicator, parsed.needsYouCount, parsed.auth, parsed.account, parsed.statusLine],
      ['idle', 0, 'signed-out', null, null],
    )
  })

  it('caps the list and every line of text, and strips control characters', () => {
    const parsed = parseTrayState({
      ...signedIn,
      heals: Array.from({ length: 60 }, (_, n) => heal(n)),
      account: `line one\nline two\u0007${'x'.repeat(500)}`,
    })
    assert.equal(parsed.heals.length, 20)
    assert.equal(parsed.account?.length, 200)
    assert.ok(parsed.account?.startsWith('line one line two x'))
  })

  it('shows no account for a window that is not signed in', () => {
    assert.equal(parseTrayState({ ...signedIn, auth: 'signed-out' }).account, null)
  })
})

describe('trayMenuItems', () => {
  it('lays a signed-in menu out in order: open, the recent list, actions, identity, quit', () => {
    assert.deepEqual(labels(trayMenuItems(parseTrayState(signedIn))), [
      'Open Adamant',
      'New Heal',
      '---',
      'repo · sha1  ·  Running',
      'repo · sha2  ·  Running',
      'repo · sha3  ·  Running',
      'repo · sha4  ·  Running',
      'repo · sha5  ·  Running',
      'More',
      'All Heals…',
      '---',
      'Settings…',
      'API localhost:8787 · 41ms',
      'Open Logs',
      '---',
      'octocat (octo@example.com)',
      'Sign Out',
      '---',
      'Quit Adamant',
    ])
  })

  it('folds heals past the fifth into More, and each one opens its own heal', () => {
    const items = trayMenuItems(parseTrayState(signedIn))
    const more = find(items, 'More')
    assert.deepEqual(labels(more.submenu ?? []), [
      'repo · sha6  ·  Running',
      'repo · sha7  ·  Running',
    ])
    assert.deepEqual(find(items, 'repo · sha3  ·  Running').action, {
      kind: 'command',
      command: { kind: 'open-heal', runId: 'run-3' },
    })
  })

  it('says so when there are no heals, and draws the reading and identity as plain lines', () => {
    const items = trayMenuItems(parseTrayState({ ...signedIn, heals: [] }))
    assert.equal(find(items, 'No recent heals').enabled, false)
    assert.equal(find(items, 'API localhost:8787 · 41ms').action, null)
    assert.equal(find(items, 'octocat (octo@example.com)').enabled, false)
  })

  it('offers Sign In to a signed-out window, and nothing that needs the signed-in app', () => {
    const items = trayMenuItems(EMPTY_TRAY_STATE)
    assert.deepEqual(labels(items), [
      'Open Adamant',
      'New Heal',
      '---',
      'Settings…',
      'Open Logs',
      '---',
      'Sign In',
      '---',
      'Quit Adamant',
    ])
    assert.equal(find(items, 'New Heal').enabled, false)
    assert.equal(find(items, 'Settings…').enabled, false)
    assert.deepEqual(find(items, 'Sign In').action, {
      kind: 'command',
      command: { kind: 'sign-in' },
    })
  })

  it('holds Sign In while a sign-in is already under way', () => {
    const items = trayMenuItems(parseTrayState({ ...EMPTY_TRAY_STATE, auth: 'signing-in' }))
    assert.equal(find(items, 'Sign In').enabled, false)
  })
})

describe('trayTooltip', () => {
  it('leads with what needs the person, then with work in flight', () => {
    assert.equal(trayTooltip(parseTrayState(signedIn)), 'Adamant: 2 heals need you')
    assert.equal(
      trayTooltip(parseTrayState({ ...signedIn, needsYouCount: 1 })),
      'Adamant: 1 heal needs you',
    )
    assert.equal(
      trayTooltip(parseTrayState({ ...signedIn, needsYouCount: 0, indicator: 'working' })),
      'Adamant: working',
    )
    assert.equal(trayTooltip(EMPTY_TRAY_STATE), 'Adamant')
  })
})

describe('trayIconFile', () => {
  it('uses a template image on macOS and follows the taskbar theme on Windows', () => {
    assert.deepEqual(trayIconFile('darwin', true), { file: 'trayTemplate.png', template: true })
    assert.deepEqual(trayIconFile('win32', true), { file: 'tray.png', template: false })
    assert.deepEqual(trayIconFile('win32', false), { file: 'tray-dark.png', template: false })
    assert.deepEqual(trayIconFile('linux', false), { file: 'tray.png', template: false })
  })
})
