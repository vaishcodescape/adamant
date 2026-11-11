import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LOCAL_SETTINGS_KEYS } from '../../../electron/shared/src/index.ts'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../electron/adamant/src'
const { localAppStateKeysToClear } = await import(`${SRC}/lib/settings/local-app-state.ts`)

describe('clearing the local app state', () => {
  it('removes every saved store but the one that says which session this is', () => {
    const cleared: string[] = localAppStateKeysToClear(LOCAL_SETTINGS_KEYS)
    assert.equal(cleared.includes('adamant:session'), false)
    assert.deepEqual([...cleared, 'adamant:session'].sort(), [...LOCAL_SETTINGS_KEYS].sort())
  })

  it('takes the stores a person would expect a reset to take', () => {
    const cleared: string[] = localAppStateKeysToClear(LOCAL_SETTINGS_KEYS)
    for (const key of [
      'adamant:settings',
      'adamant:tabs',
      'adamant:layout',
      'adamant:keybindings',
    ]) {
      assert.ok(cleared.includes(key), key)
    }
  })
})
