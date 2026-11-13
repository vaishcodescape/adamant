import { useEffect, useRef } from 'react'
import { ACTION_IDS, isPaneActionId, type PaneActionId } from '@/lib/keybindings/actions'
import { resolveMatchingChord } from '@/lib/keybindings/chord'
import { findActionMatchForChord, registerDynamicActionHandler } from '@/lib/keybindings/dispatch'
import { isMac } from '@/lib/keybindings/platform'

/** What the open surface does for each pane action it has. An action left out does nothing. */
export type ShellKeyHandlers = Readonly<Partial<Record<PaneActionId, () => void>>>

const PANE_ACTIONS: ReadonlyArray<PaneActionId> = ACTION_IDS.filter(isPaneActionId)

// Stepping through tabs may repeat while the chord is held. Everything else acts once per
// press: a held chord must not close a row of tabs or flip the sidebar open and shut.
const REPEATING: ReadonlySet<PaneActionId> = new Set<PaneActionId>([
  'pane.tab.next',
  'pane.tab.prev',
])

/** A dialog drawn over the surface owns the keyboard; a popover or a menu inside it does not. */
function isModalOpen(): boolean {
  return (
    document.querySelector(
      '[data-slot="dialog-content"][data-state="open"], [role="alertdialog"][data-state="open"], dialog[open]',
    ) !== null
  )
}

function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('[data-terminal-host]') !== null
}

/**
 * Makes the pane actions work while a surface is on screen. The keybinding provider leaves
 * these actions alone (they are "externally handled"), so their chords do nothing special on
 * Home or in Settings; here the surface listens for them itself, and registers the same
 * handlers for the command palette, which dispatches by action id.
 *
 * The handlers are read at the moment of the key press, so a caller may pass a fresh object on
 * every render.
 */
export function useShellKeybindings(handlers: ShellKeyHandlers): void {
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })
  // Which actions this surface has is fixed for its lifetime; the string keeps the effect still.
  const handled = PANE_ACTIONS.filter((id) => handlers[id] !== undefined).join(' ')

  useEffect(() => {
    const ids = PANE_ACTIONS.filter((id) => handled.split(' ').includes(id))
    const unregister = ids.map((id) =>
      registerDynamicActionHandler(id, () => latest.current[id]?.()),
    )
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      // AltGr is Ctrl+Alt to the event on Windows and Linux, and it types a character.
      if (event.getModifierState('AltGraph')) return
      const chord = resolveMatchingChord(event)
      if (chord === null) return
      const match = findActionMatchForChord(chord)
      if (match === null || !isPaneActionId(match.actionId)) return
      const id = match.actionId
      const handler = latest.current[id]
      if (handler === undefined || isModalOpen()) return
      // A Ctrl chord the shell itself reads (Ctrl+W, Ctrl+[) goes to a focused terminal, unless
      // the user bound it to the action on purpose.
      if (
        !isMac() &&
        event.ctrlKey &&
        match.terminalPolicy === 'shell' &&
        isTerminalTarget(event.target)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat && !REPEATING.has(id)) return
      handler()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      unregister.forEach((stop) => stop())
    }
  }, [handled])
}
