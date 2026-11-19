import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
seedLocalSettings({}, { setLocalSetting: async () => {} })
const {
  PROVIDER_ENABLEMENT_FLOOR_HINT,
  activeProviderId,
  enabledProviderIds,
  isProviderEnabled,
  providerDisableBlockedReason,
  readDisabledProviderIds,
  withProviderEnabled,
} = await import(`${SRC}/lib/providers/provider-enablement.ts`)
const { useProviderSettingsStore } = await import(
  `${SRC}/stores/providers/provider-settings-store.ts`
)

beforeEach(() => useProviderSettingsStore.setState({ disabledProviderIds: [] }))

describe('which providers are on', () => {
  it('lists every provider while none is switched off', () => {
    assert.deepEqual(enabledProviderIds([]), ['claude', 'codex', 'cursor', 'openrouter'])
    assert.equal(isProviderEnabled('codex', []), true)
  })

  it('leaves a switched-off provider out, in provider order', () => {
    assert.deepEqual(enabledProviderIds(['codex']), ['claude', 'cursor', 'openrouter'])
    assert.equal(isProviderEnabled('codex', ['codex']), false)
  })

  it('switches a provider off and on again, keeping the list in provider order', () => {
    const off = withProviderEnabled(['cursor'], 'claude', false)
    assert.deepEqual(off, ['claude', 'cursor'])
    assert.deepEqual(withProviderEnabled(off, 'cursor', true), ['claude'])
  })

  it('refuses to switch off the last provider that is on', () => {
    const disabled = ['claude', 'cursor', 'openrouter']
    assert.equal(providerDisableBlockedReason('codex', disabled), PROVIDER_ENABLEMENT_FLOOR_HINT)
    assert.deepEqual(withProviderEnabled(disabled, 'codex', false), disabled)
    // The ones already off have nothing to refuse, and one more can still be turned on.
    assert.equal(providerDisableBlockedReason('claude', disabled), null)
    assert.equal(providerDisableBlockedReason('codex', ['cursor']), null)
  })
})

describe('the provider a prompt runs on', () => {
  it('is the chosen provider while it is on', () => {
    assert.equal(activeProviderId('codex', ['cursor']), 'codex')
  })

  it('falls to the first provider that is on when the chosen one is off', () => {
    assert.equal(activeProviderId('claude', ['claude']), 'codex')
    assert.equal(activeProviderId('cursor', ['claude', 'cursor']), 'codex')
  })
})

describe('reading the saved list back', () => {
  it('keeps known ids only, in provider order', () => {
    assert.deepEqual(readDisabledProviderIds(['cursor', 'gpt', 3, 'claude']), ['claude', 'cursor'])
    assert.deepEqual(readDisabledProviderIds('claude'), [])
    assert.deepEqual(readDisabledProviderIds(undefined), [])
  })

  it('reads a list that switches everything off as nothing switched off', () => {
    assert.deepEqual(readDisabledProviderIds(['claude', 'codex', 'cursor', 'openrouter']), [])
  })
})

describe('the provider settings store', () => {
  it('applies a switch, and holds the floor', () => {
    const { setProviderEnabled } = useProviderSettingsStore.getState()
    setProviderEnabled('claude', false)
    setProviderEnabled('cursor', false)
    setProviderEnabled('openrouter', false)
    assert.deepEqual(useProviderSettingsStore.getState().disabledProviderIds, [
      'claude',
      'cursor',
      'openrouter',
    ])
    setProviderEnabled('codex', false)
    assert.deepEqual(useProviderSettingsStore.getState().disabledProviderIds, [
      'claude',
      'cursor',
      'openrouter',
    ])
    setProviderEnabled('claude', true)
    assert.deepEqual(useProviderSettingsStore.getState().disabledProviderIds, [
      'cursor',
      'openrouter',
    ])
  })
})
