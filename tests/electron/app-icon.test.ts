import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { APP_ICON_IDS, DEFAULT_APP_ICON } from '../../packages/desktop-contract/src/index.ts'
import {
  APP_ICON_ID_LIST,
  requireAppIconId,
  savedAppIconId,
} from '../../apps/desktop/src/main/app-icon-id.mts'

describe('app icon ids', () => {
  it('main accepts exactly the ids the contract lists', () => {
    assert.deepEqual([...APP_ICON_ID_LIST], [...APP_ICON_IDS])
    assert.ok(APP_ICON_ID_LIST.includes(DEFAULT_APP_ICON))
  })

  it('refuses a request for anything else, so no renderer string reaches a file path', () => {
    assert.equal(requireAppIconId('neon'), 'neon')
    for (const value of ['../../etc/passwd', 'NEON', '', null, 4, { id: 'neon' }]) {
      assert.throws(() => requireAppIconId(value), { message: 'Unknown app icon' })
    }
  })

  it('reads a saved choice, and falls back to the default for a missing or damaged file', () => {
    assert.equal(savedAppIconId('{"id":"chrome"}', 'steel'), 'chrome')
    for (const raw of [null, '', 'not json', '{"id":"plaid"}', '"chrome"', '[]', 'null']) {
      assert.equal(savedAppIconId(raw, 'steel'), 'steel', String(raw))
    }
  })
})
