import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { SETTINGS_SECTIONS, isSettingsSectionId } = await import(`${SRC}/lib/settings-sections.ts`)
const { SETTINGS_SEARCH_COLLECTIONS, SETTINGS_SEARCH_ENTRIES } = await import(
  `${SRC}/lib/settings-search/settings-search-entries.ts`
)

interface Entry {
  readonly section: string
  readonly anchor: string | null
  readonly kind: string
  readonly label: string
  readonly group: string | null
  readonly keywords: ReadonlyArray<string>
}
const entries: ReadonlyArray<Entry> = SETTINGS_SEARCH_ENTRIES
const sectionIds: string[] = SETTINGS_SECTIONS.map((section: { id: string }) => section.id)

describe('the settings sections', () => {
  it('offers the pages a heal, a provider and a terminal are set up on', () => {
    for (const id of ['providers', 'shell', 'notifications', 'layout', 'repositories']) {
      assert.ok(isSettingsSectionId(id), `${id} is not a section`)
    }
  })

  it('keeps each group of the rail contiguous, so no heading is drawn twice', () => {
    const groups: string[] = SETTINGS_SECTIONS.map((section: { group: string }) => section.group)
    const runs = groups.filter((group, index) => index === 0 || group !== groups[index - 1])
    assert.equal(new Set(runs).size, runs.length, runs.join(' > '))
  })
})

describe('the settings search index', () => {
  it('has one collection per section, in the order the rail lists them', () => {
    assert.deepEqual(
      SETTINGS_SEARCH_COLLECTIONS.map((collection: { section: string }) => collection.section),
      sectionIds,
    )
  })

  it('gives every section a page entry that lands at its top', () => {
    for (const id of sectionIds) {
      const page = entries.filter((entry) => entry.section === id && entry.kind === 'section')
      assert.equal(page.length, 1, id)
      assert.equal(page[0]?.anchor, null, id)
    }
  })

  it('never uses one anchor for two elements', () => {
    const seen = new Map<string, string>()
    for (const entry of entries) {
      if (entry.anchor === null) continue
      const owner = `${entry.section} ▸ ${entry.label}`
      assert.equal(seen.get(entry.anchor), undefined, `${entry.anchor}: ${owner}`)
      seen.set(entry.anchor, owner)
    }
  })

  it('names every entry', () => {
    for (const entry of entries) {
      assert.ok(entry.label.trim().length > 0, `${entry.section} has an unnamed entry`)
    }
  })

  it('finds the rows the new pages draw', () => {
    const has = (section: string, label: string): boolean =>
      entries.some((entry) => entry.section === section && entry.label === label)
    assert.ok(has('providers', 'Enabled'))
    assert.ok(has('providers', 'Default model'))
    assert.ok(has('providers', 'Show in status bar'))
    assert.ok(has('shell', 'Shell program'))
    assert.ok(has('shell', 'Startup arguments'))
    assert.ok(has('shell', 'Environment variables'))
    assert.ok(has('notifications', 'A pull request needs review'))
    assert.ok(has('notifications', 'Test notification'))
    assert.ok(has('layout', 'Tab position'))
    assert.ok(has('layout', 'Home tab'))
    assert.ok(has('repositories', 'Install on GitHub'))
    assert.ok(has('repositories', 'Connected repositories'))
    assert.ok(has('appearance', 'App icon'))
  })

  it('finds a reading’s placement rows through the reading’s own card', () => {
    const usage = entries.find(
      (entry) => entry.section === 'layout' && entry.label === 'Usage limits',
    )
    assert.ok(usage?.keywords.includes('Where it sits'))
    assert.ok(usage?.keywords.includes('End of the status bar'))
  })

  it('withholds the rows that act through main where there is no main', () => {
    const test = SETTINGS_SEARCH_ENTRIES.find(
      (entry: Entry) => entry.section === 'notifications' && entry.label === 'Test notification',
    )
    assert.equal(test.availableWhen({ desktop: true }), true)
    assert.equal(test.availableWhen({ desktop: false }), false)
  })
})
