import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs, installDocumentStub } from '../../helpers/renderer-env.ts'

installBrowserStubs()
// The applier does its first apply and subscribes at import, so the document must exist first.
const doc = installDocumentStub()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
seedLocalSettings({}, { setLocalSetting: async () => {} })
const applier = await import(`${SRC}/lib/theme-applier.ts`)
const { useSettingsStore } = await import(`${SRC}/stores/settings/settings-store.ts`)

describe('theme applier', () => {
  it('applying a preset sets the mode class and data-theme', () => {
    const s = useSettingsStore.getState()
    s.setTheme('dark')
    s.setThemePreset('dracula')
    assert.ok(doc.classes.has('dark'))
    assert.equal(doc.attrs.get('data-theme'), 'dracula')
    assert.equal(applier.getActiveThemePreset(), 'dracula')
  })

  it('a second apply replaces the first instead of stacking', () => {
    const s = useSettingsStore.getState()
    s.setTheme('dark')
    s.setThemePreset('dracula')
    s.setThemePreset('nord')
    s.setTheme('light')
    assert.deepEqual([...doc.classes], ['light'])
    assert.equal(doc.attrs.get('data-theme'), 'nord')
  })

  it('bumps the revision and notifies subscribers after the DOM changed', () => {
    const before = applier.getThemeRevision()
    let seen: string | undefined
    const off = applier.subscribeResolvedTheme(() => {
      seen = doc.attrs.get('data-theme')
    })
    useSettingsStore.getState().setThemePreset('github')
    off()
    assert.equal(seen, 'github')
    assert.ok(applier.getThemeRevision() > before)
  })
})
