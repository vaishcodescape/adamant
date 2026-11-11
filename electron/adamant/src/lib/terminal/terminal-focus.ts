// The panes on screen, by terminal id, so whatever opens a terminal's tab can hand it the
// keyboard without reaching into the pane.
const focusers = new Map<string, () => void>()

/** Called by a pane while it is mounted; returns the function that takes it back out. */
export function registerTerminalFocus(terminalId: string, focus: () => void): () => void {
  focusers.set(terminalId, focus)
  return () => {
    if (focusers.get(terminalId) === focus) focusers.delete(terminalId)
  }
}

/** Puts the keyboard in a terminal's pane. False when that terminal has no pane on screen. */
export function focusTerminal(terminalId: string): boolean {
  const focus = focusers.get(terminalId)
  if (focus === undefined) return false
  focus()
  return true
}
