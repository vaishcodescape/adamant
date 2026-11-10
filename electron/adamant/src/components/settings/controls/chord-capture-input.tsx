// Ported from traycer clients/gui-app/src/components/settings/controls/chord-capture-input.tsx (MIT)
import {
  ChordCaptureCore,
  type ChordCaptureCheck,
} from '@/components/settings/controls/chord-capture-core'
import { parseChordString, type ChordString } from '@/lib/keybindings/chord'
import { isMac } from '@/lib/keybindings/platform'
import { findConflict } from '@/lib/keybindings/conflicts'
import { ACTION_META, resolveActionDefaultChord, type ActionId } from '@/lib/keybindings/actions'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'

// An action is "Control-aware" when its platform-effective default chord targets
// the Control key specifically (e.g. the dictation toggle, and the model-picker
// toggle's ⌃⌥M on macOS). Only these capture ⌃ vs ⌘ distinctly; every other
// action keeps the lenient capture (Control → `mod`) so rebinding a normal
// action by pressing Control on macOS still produces a binding that fires on ⌘
// as before.
function isControlAwareAction(actionId: ActionId): boolean {
  const def = resolveActionDefaultChord(ACTION_META[actionId])
  return def !== null && parseChordString(def)?.ctrl === true
}

interface ChordCaptureInputProps {
  actionId: ActionId
  value: ChordString | null
  onChange: (next: ChordString) => void
  onClear: () => void
}

/**
 * Click the chip to enter capture mode; the next full chord keydown becomes
 * the new binding. Escape cancels capture, Backspace clears the binding.
 * Duplicate chords block save with an inline error; OS-clash chords save
 * but show a warning. No separate clear button - use Backspace while the
 * chip is active.
 */
export function ChordCaptureInput(props: ChordCaptureInputProps) {
  const { actionId, value, onChange, onClear } = props
  const controlAware = isControlAwareAction(actionId)
  // A global summon shortcut is not ported, so nothing outside the table reserves a chord.
  const externalReserved: ReadonlyArray<never> = []

  return (
    <ChordCaptureCore
      value={value}
      controlAware={controlAware}
      requireModifier={false}
      disabled={false}
      clearResolvesTo={null}
      label={actionId}
      onCapture={onChange}
      onClear={onClear}
      checkConflict={(candidate): ChordCaptureCheck | null => {
        // For a Control-aware action on macOS, reject a Command (`mod`)
        // capture: ⌘ chords can't drive hold/toggle there (no key-release
        // event).
        if (controlAware && isMac() && parseChordString(candidate)?.mod === true) {
          return {
            blocksCommit: true,
            conflict: {
              severity: 'os-clash',
              conflictingActionId: null,
              message: "Use Control (⌃), not ⌘ - macOS can't detect ⌘ key-release.",
            },
          }
        }
        const bindings = useKeybindingStore.getState().bindings
        const result = findConflict(bindings, actionId, candidate, externalReserved)
        if (result === null) return null
        return {
          blocksCommit: result.severity === 'duplicate',
          conflict: result,
        }
      }}
    />
  )
}
