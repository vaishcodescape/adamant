/** The parts of a keyboard event the terminal's key rules read. */
export interface TerminalKeyEvent {
  readonly type: string
  readonly key: string
  readonly code: string
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
}

export interface TerminalKeyContext {
  readonly platform: 'mac' | 'windows' | 'linux'
  readonly hasSelection: boolean
  /** A full-screen program (vim, less) has the screen, so there is no scrollback to move. */
  readonly alternateScreen: boolean
}

export type TerminalKeyAction =
  /** The terminal encodes the key for the shell as it normally would. */
  | { readonly kind: 'terminal' }
  /** These bytes go to the shell in place of the key. */
  | { readonly kind: 'input'; readonly data: string }
  /** The selection is copied; the shell does not see the key. */
  | { readonly kind: 'copy' }
  /** Not the shell's key: the app and the system act on it (copy, paste, the app's own chords). */
  | { readonly kind: 'native' }
  | { readonly kind: 'select-all' }
  | { readonly kind: 'scroll'; readonly to: 'top' | 'bottom' | 'page-up' | 'page-down' }

const TERMINAL: TerminalKeyAction = { kind: 'terminal' }
const NATIVE: TerminalKeyAction = { kind: 'native' }
const COPY: TerminalKeyAction = { kind: 'copy' }
const input = (data: string): TerminalKeyAction => ({ kind: 'input', data })

/** The line-editing chords a Mac user expects, as the control codes a shell understands. */
function macLineEdit(event: TerminalKeyEvent): TerminalKeyAction | null {
  if (event.ctrlKey || event.shiftKey) return null
  if (event.metaKey && !event.altKey) {
    if (event.key === 'ArrowLeft') return input('\x01')
    if (event.key === 'ArrowRight') return input('\x05')
    if (event.key === 'Backspace') return input('\x15')
  }
  if (event.altKey && !event.metaKey) {
    if (event.key === 'ArrowLeft') return input('\x1bb')
    if (event.key === 'ArrowRight') return input('\x1bf')
  }
  return null
}

/**
 * Keys that move the scrollback. A full-screen program has none, so there the key goes to the
 * program, which pages or jumps by itself.
 */
function scrollKey(event: TerminalKeyEvent, context: TerminalKeyContext): TerminalKeyAction | null {
  if (event.altKey || event.shiftKey) return null
  const mac = context.platform === 'mac'
  const chord = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  const plain = !event.metaKey && !event.ctrlKey
  if (event.key === 'Home' || event.key === 'End') {
    // On a Mac the bare keys scroll too; line editing there is on Cmd and Ctrl chords.
    if (!chord && !(mac && plain)) return null
    if (context.alternateScreen) return TERMINAL
    return { kind: 'scroll', to: event.key === 'Home' ? 'top' : 'bottom' }
  }
  if ((event.key === 'PageUp' || event.key === 'PageDown') && plain) {
    if (context.alternateScreen) return TERMINAL
    return { kind: 'scroll', to: event.key === 'PageUp' ? 'page-up' : 'page-down' }
  }
  return null
}

/**
 * What a key press in a terminal does before the terminal encodes it. Copy and paste follow
 * each platform: Cmd+C and Cmd+V on a Mac; Ctrl+Shift+C and Ctrl+Shift+V elsewhere, with
 * Windows also taking Ctrl+V, and Ctrl+C when text is selected. A bare Ctrl+C always
 * interrupts.
 */
export function terminalKeyAction(
  event: TerminalKeyEvent,
  context: TerminalKeyContext,
): TerminalKeyAction {
  if (event.type !== 'keydown') return TERMINAL

  if (context.platform === 'mac') {
    const lineEdit = macLineEdit(event)
    if (lineEdit !== null) return lineEdit
  }

  const scroll = scrollKey(event, context)
  if (scroll !== null) return scroll

  if (context.platform === 'mac') {
    if (!event.metaKey || event.ctrlKey || event.altKey) return TERMINAL
    // The page's own select-all would select the app around the terminal.
    if (event.code === 'KeyA' && !event.shiftKey) return { kind: 'select-all' }
    // No Cmd chord is text for a shell.
    return NATIVE
  }

  if (event.ctrlKey && !event.altKey && !event.metaKey) {
    if (event.code === 'KeyC') {
      if (event.shiftKey) return COPY
      return context.platform === 'windows' && context.hasSelection ? COPY : TERMINAL
    }
    if (event.code === 'KeyV') {
      // On Linux a bare Ctrl+V is the shell's own (insert the next key as it is).
      return event.shiftKey || context.platform === 'windows' ? NATIVE : TERMINAL
    }
    if (event.key === 'Insert' && !event.shiftKey) return COPY
  }
  if (event.key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.altKey) return NATIVE
  return TERMINAL
}
