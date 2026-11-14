import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EMPTY_LOCAL_SETTINGS,
  chromeColors,
  isChromeColor,
  localSettingEntry,
  parseLocalSettings,
  withStoreValue,
} from '../../apps/desktop/src/main/local-settings.mts'

const KEYS = ['adamant:settings', 'adamant:tabs']
const MAX = 32

describe('local settings document', () => {
  it('starts empty when there is no file or the file is not JSON', () => {
    assert.deepEqual(parseLocalSettings(null, KEYS, MAX), EMPTY_LOCAL_SETTINGS)
    assert.deepEqual(parseLocalSettings('{not json', KEYS, MAX), EMPTY_LOCAL_SETTINGS)
    assert.deepEqual(parseLocalSettings('[1,2]', KEYS, MAX), EMPTY_LOCAL_SETTINGS)
  })

  it('keeps only known keys holding text within the size cap', () => {
    const raw = JSON.stringify({
      version: 1,
      stores: {
        'adamant:settings': '{"a":1}',
        'adamant:tabs': 'x'.repeat(MAX + 1),
        'someone-elses-key': 'nope',
        'adamant:theme-library': 5,
      },
      chrome: null,
    })
    assert.deepEqual(parseLocalSettings(raw, KEYS, MAX).stores, { 'adamant:settings': '{"a":1}' })
  })

  it('drops window colours that do not check out, without losing the stores', () => {
    const raw = JSON.stringify({
      stores: { 'adamant:settings': 'ok' },
      chrome: { color: 'url(javascript:1)', symbolColor: '#fff', themeSource: 'dark' },
    })
    const parsed = parseLocalSettings(raw, KEYS, MAX)
    assert.equal(parsed.chrome, null)
    assert.deepEqual(parsed.stores, { 'adamant:settings': 'ok' })
  })

  it('reads back saved window colours', () => {
    const chrome = { color: 'rgb(11, 11, 13)', symbolColor: '#e5e5e5', themeSource: 'system' }
    const parsed = parseLocalSettings(JSON.stringify({ stores: {}, chrome }), KEYS, MAX)
    assert.deepEqual(parsed.chrome, chrome)
  })

  it('sets and removes one store without touching the others', () => {
    const one = withStoreValue(EMPTY_LOCAL_SETTINGS, 'adamant:settings', 'a')
    const two = withStoreValue(one, 'adamant:tabs', 'b')
    assert.deepEqual(two.stores, { 'adamant:settings': 'a', 'adamant:tabs': 'b' })
    assert.deepEqual(withStoreValue(two, 'adamant:settings', null).stores, { 'adamant:tabs': 'b' })
    assert.deepEqual(EMPTY_LOCAL_SETTINGS.stores, {}, 'the shared empty document is not mutated')
  })
})

describe('app:set-local-settings arguments', () => {
  it('accepts a known key with text or null', () => {
    assert.deepEqual(localSettingEntry('adamant:tabs', 'v', KEYS, MAX), {
      key: 'adamant:tabs',
      value: 'v',
    })
    assert.deepEqual(localSettingEntry('adamant:tabs', null, KEYS, MAX), {
      key: 'adamant:tabs',
      value: null,
    })
  })

  it('refuses unknown keys, non-text values and oversized values', () => {
    assert.throws(() => localSettingEntry('__proto__', 'v', KEYS, MAX), /Unknown/)
    assert.throws(() => localSettingEntry(7, 'v', KEYS, MAX), /Unknown/)
    assert.throws(
      () => localSettingEntry('adamant:tabs', { a: 1 }, KEYS, MAX),
      /too large or not text/,
    )
    assert.throws(
      () => localSettingEntry('adamant:tabs', 'x'.repeat(MAX + 1), KEYS, MAX),
      /too large or not text/,
    )
  })
})

describe('window:set-chrome-colors arguments', () => {
  it('accepts hex and the rgb forms getComputedStyle produces', () => {
    for (const color of ['#fff', '#0b0b0d', '#0b0b0dff', 'rgb(11, 11, 13)', 'rgba(1,2,3,0.5)']) {
      assert.equal(isChromeColor(color), true, color)
    }
  })

  it('refuses anything else a renderer could send', () => {
    for (const color of [
      'red',
      'oklch(0.2 0 0)',
      'rgb(300, 0, 0)',
      'rgb(1, 2, 3, 0.5)',
      'rgba(1, 2, 3)',
      'rgba(1, 2, 3, 2)',
      'var(--canvas)',
      '',
      null,
      42,
    ]) {
      assert.equal(isChromeColor(color), false, String(color))
    }
  })

  it('returns only the three fields, and only when all three are valid', () => {
    assert.deepEqual(
      chromeColors({ color: '#000', symbolColor: '#fff', themeSource: 'light', extra: 'x' }),
      { color: '#000', symbolColor: '#fff', themeSource: 'light' },
    )
    assert.throws(() => chromeColors(null), /Invalid window colours/)
    assert.throws(() => chromeColors({ color: '#000', symbolColor: 'white', themeSource: 'light' }))
    assert.throws(
      () => chromeColors({ color: '#000', symbolColor: '#fff', themeSource: 'sepia' }),
      /theme source/,
    )
  })
})
