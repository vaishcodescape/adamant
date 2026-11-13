import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const { seedLocalSettings } = await import(`${SRC}/lib/persist/local-settings-storage.ts`)
seedLocalSettings({}, { setLocalSetting: async () => {} })
const actions = await import(`${SRC}/lib/keybindings/actions.ts`)
const { findConflict } = await import(`${SRC}/lib/keybindings/conflicts.ts`)
const { useKeybindingStore } = await import(`${SRC}/stores/settings/keybinding-store.ts`)
const { ACTION_IDS, ACTION_META, getDefaultBindings, effectiveBinding } = actions

const chordActions = ACTION_IDS.filter((id: string) => ACTION_META[id].kind === 'chord')
const digitActions = ACTION_IDS.filter((id: string) => ACTION_META[id].kind === 'digit')

beforeEach(() => useKeybindingStore.getState().resetAll())

describe('keybinding table defaults', () => {
  it('has a meta entry for every action id, keyed by its own id', () => {
    assert.ok(ACTION_IDS.length > 0)
    assert.equal(new Set(ACTION_IDS).size, ACTION_IDS.length)
    for (const id of ACTION_IDS) assert.equal(ACTION_META[id].id, id)
  })

  it('the store starts on the table defaults', () => {
    assert.deepEqual(useKeybindingStore.getState().bindings, getDefaultBindings())
    assert.deepEqual(Object.keys(getDefaultBindings()).sort(), [...ACTION_IDS].sort())
  })

  it('no two available chord actions share a default chord', () => {
    const seen = new Map<string, string>()
    for (const id of chordActions) {
      const chord = getDefaultBindings()[id]
      if (chord === null) continue
      assert.equal(seen.get(chord), undefined, `${id} duplicates ${seen.get(chord)} on ${chord}`)
      seen.set(chord, id)
    }
  })
})

describe('conflicts', () => {
  it('rejects a chord another action already holds', () => {
    const [first, second] = chordActions.filter((id: string) => getDefaultBindings()[id] !== null)
    const bindings = getDefaultBindings()
    const taken = bindings[first]
    const result = findConflict(bindings, second, taken, [])
    assert.equal(result?.severity, 'duplicate')
    assert.equal(result?.conflictingActionId, first)
  })

  it('does not flag an action against its own chord', () => {
    const [first] = chordActions.filter((id: string) => getDefaultBindings()[id] !== null)
    const bindings = getDefaultBindings()
    assert.notEqual(findConflict(bindings, first, bindings[first], [])?.severity, 'duplicate')
  })

  it('rejects a chord a reserved external shortcut holds', () => {
    const result = findConflict(getDefaultBindings(), null, 'mod+shift+9', [
      { id: 'summon', label: 'the summon shortcut', chord: 'mod+shift+9' },
    ])
    assert.equal(result?.severity, 'duplicate')
    assert.equal(result?.conflictingActionId, null)
  })

  it('warns about an OS chord and passes a free one', () => {
    assert.equal(findConflict(getDefaultBindings(), null, 'mod+q', [])?.severity, 'os-clash')
    assert.equal(findConflict(getDefaultBindings(), null, 'mod+alt+shift+f12', []), null)
  })
})

describe('digit actions', () => {
  it('are declared as digit kind and bound to a modifier-only chord', () => {
    assert.ok(digitActions.includes('epic.switch.byDigit'))
    assert.ok(digitActions.includes('app.settings.section.byDigit'))
    for (const id of digitActions) assert.equal(getDefaultBindings()[id], 'alt')
  })

  it('stay digit actions and keep their modifier mask uncanonicalised when rebound', () => {
    useKeybindingStore.getState().setBinding('epic.switch.byDigit', 'ctrl')
    assert.equal(useKeybindingStore.getState().bindings['epic.switch.byDigit'], 'ctrl')
    assert.equal(ACTION_META['epic.switch.byDigit'].kind, 'digit')
  })
})

describe('clearing and falling back', () => {
  const id = chordActions.find((a: string) => getDefaultBindings()[a] !== null)

  it('clearing unbinds the action so it matches no chord', () => {
    useKeybindingStore.getState().clearBinding(id)
    const { bindings } = useKeybindingStore.getState()
    assert.equal(bindings[id], null)
    assert.equal(effectiveBinding(bindings, id), null)
  })

  it('resetting restores the default for a cleared or rebound action', () => {
    const s = useKeybindingStore.getState()
    s.clearBinding(id)
    s.resetAll()
    assert.equal(useKeybindingStore.getState().bindings[id], getDefaultBindings()[id])
  })

  it('an action missing from stored bindings falls back to its default; a stored null stays cleared', () => {
    const merge = useKeybindingStore.persist.getOptions().merge
    const current = useKeybindingStore.getState()
    const other = chordActions.find((a: string) => a !== id && getDefaultBindings()[a] !== null)
    const merged = merge({ bindings: { [other]: null } }, current)
    assert.equal(merged.bindings[other], null)
    assert.equal(merged.bindings[id], getDefaultBindings()[id])
  })

  it('a wiped storage key resets to defaults', () => {
    const merge = useKeybindingStore.persist.getOptions().merge
    useKeybindingStore.getState().clearBinding(id)
    const merged = merge(undefined, useKeybindingStore.getState())
    assert.deepEqual(merged.bindings, getDefaultBindings())
  })
})
