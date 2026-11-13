import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
// A window last used before the green theme was renamed saved its old id.
seedLocalSettings(
  {
    'adamant:settings': JSON.stringify({
      state: { theme: 'dark', themePreset: 'retired-preset' },
      version: 1,
    }),
  },
  { setLocalSetting: async () => {} },
)
const { useSettingsStore } = await import(`${SRC}/stores/settings/settings-store.ts`)
const { DEFAULT_THEME_PRESET } = await import(`${SRC}/lib/theme-presets.ts`)

describe('saved settings from an older build', () => {
  it('opens on the default theme when the saved preset no longer exists', () => {
    assert.equal(DEFAULT_THEME_PRESET, 'adamant')
    assert.equal(useSettingsStore.getState().themePreset, 'adamant')
    assert.equal(useSettingsStore.getState().theme, 'dark')
  })
})
