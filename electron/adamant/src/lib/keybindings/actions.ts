// Ported from traycer clients/gui-app/src/lib/keybindings/actions.ts (MIT). The table is pruned to
// the actions Adamant has: Traycer's canvas, tile, composer, terminal, browser, soundtrack, voice,
// model picker and zoom actions belong to dropped features (zoom is the app menu's). Ids and
// default chords are Traycer's where the action survives; `app.sign-out` is Adamant's.
import { canonicalChord, type ChordString } from '@/lib/keybindings/chord'
import { isMac } from '@/lib/keybindings/platform'
import { isMobileApp } from '@/lib/mobile-app'

/**
 * Stable identifiers for every keyboard-bindable action in the app. Adding
 * a new action: append to `ACTION_IDS`, define metadata in
 * `ACTION_META`, and wire the handler in `dispatch.ts` (or register at
 * runtime via `registerDynamicActionHandler` from a context-aware bridge).
 *
 * Action `kind`:
 *  - `"chord"`: bound to a full chord like `mod+shift+h`. One binding
 *    triggers one handler.
 *  - `"digit"`: bound to a modifier-only chord like `mod`. At runtime the
 *    dispatcher pairs the held modifier with a concurrently-pressed digit
 *    (0..9) and calls a single handler that receives the digit. Used by
 *    `epic.switch.byDigit` (multi-digit tab numbers) and the scoped
 *    single-digit `app.settings.section.byDigit`.
 */
export const ACTION_IDS = [
  'epic.switch.byDigit',
  'epic.new',
  'epic.next',
  'epic.prev',
  'epic.close',
  'app.status-bar.toggle',
  'app.tabs.vertical.toggle',
  'app.tabs.vertical.collapse',
  'nav.back',
  'nav.forward',
  'app.history.open',
  'app.home.open',
  'app.settings.open',
  'app.settings.section.byDigit',
  'app.palette.open',
  'app.sign-out',
] as const

export type ActionId = (typeof ACTION_IDS)[number]

export type ActionCategory = 'tabs' | 'app'

export type ActionKind = 'chord' | 'digit'

export type TerminalPolicy = 'app' | 'shell'

/**
 * An action's default chord. A bare string (or `null` for "unbound") is the
 * same on every platform. A `{ mac, other }` pair declares per-platform
 * defaults, resolved through `resolveActionDefaultChord` - used when a chord
 * must differ by OS (e.g. ⌃⌥M on macOS vs an AltGr-safe Alt+Shift+M elsewhere).
 */
export type ActionDefaultChord =
  ChordString | null | { readonly mac: ChordString; readonly other: ChordString }

export interface ActionMeta {
  readonly id: ActionId
  readonly label: string
  readonly description: string
  readonly category: ActionCategory
  readonly kind: ActionKind
  readonly defaultChord: ActionDefaultChord
  readonly secondaryChord: ActionDefaultChord | undefined
  /**
   * When a terminal is focused on Windows/Linux, only mark default Ctrl chords
   * as "shell" if @xterm/xterm's evaluateKeyboardEvent actually emits PTY
   * bytes. Plain Ctrl covers A-Z, space, 3-8, /, [, \, and ]; Ctrl+Alt letters
   * and space use xterm's Escape-prefixed Alt path. Other Ctrl chords must stay
   * app-owned or the key becomes a terminal no-op.
   */
  readonly terminalPolicy: TerminalPolicy
  readonly secondaryTerminalPolicy: TerminalPolicy | undefined
  /**
   * Whether the surface this action acts on exists only outside the installed
   * mobile app (`isMobileApp()`), which makes the action itself unavailable
   * there: the command palette omits its row and its handler is never
   * registered, so invoking it is impossible rather than silently inert.
   *
   * Both halves READ this field - `isPaletteEligible` in `actions.source.ts`
   * for the row, and the action's own bridge for the handler (see
   * `status-bar-keybinding-bridge.tsx`). Neither hard-codes `isMobileApp()`,
   * so setting the flag on a new action is enough to get both.
   *
   * Required rather than optional so every action states the answer - a new
   * action's author has to decide whether a phone can act on it, and the
   * common answer (`false`, it works everywhere) is the one being asserted
   * rather than the one that happened to be left out.
   *
   * The Keybindings settings section is already omitted on mobile
   * (`MOBILE_APP_OMITTED_SECTION_IDS`), so nothing there needs this flag: a
   * desktop-only action cannot be bound to a chord on a phone in the first
   * place.
   */
  readonly desktopOnly: boolean
}

/**
 * The platform-effective default chord for an action (`null` when unbound), in
 * canonical form for a `chord` action (a `digit` action's is a modifier mask).
 */
export function resolveActionDefaultChord(meta: ActionMeta): ChordString | null {
  return resolveChord(meta, meta.defaultChord)
}

/** The platform-effective secondary chord for an action, if one exists. */
export function resolveActionSecondaryChord(meta: ActionMeta): ChordString | null {
  return resolveChord(meta, meta.secondaryChord ?? null)
}

function resolveChord(meta: ActionMeta, def: ActionDefaultChord): ChordString | null {
  if (def === null) return null
  if (typeof def === 'string') return canonicalBinding(meta, def)
  return canonicalBinding(meta, isMac() ? def.mac : def.other)
}

/** A binding for this action in the form the dispatcher compares. */
export function canonicalBinding(meta: ActionMeta, chord: ChordString): ChordString {
  return meta.kind === 'chord' ? canonicalChord(chord) : chord
}

export const ACTION_META: Readonly<Record<ActionId, ActionMeta>> = {
  'epic.switch.byDigit': {
    id: 'epic.switch.byDigit',
    label: 'Switch tab by number',
    description: 'Hold the configured modifiers and type a tab number to jump to that tab.',
    category: 'tabs',
    kind: 'digit',
    defaultChord: 'alt',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'epic.new': {
    id: 'epic.new',
    label: 'Start a repair',
    description: 'Go to Home, where a repair starts.',
    category: 'tabs',
    kind: 'chord',
    defaultChord: 'mod+n',
    secondaryChord: undefined,
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'epic.next': {
    id: 'epic.next',
    label: 'Next tab',
    description: 'Activate the next tab in the strip.',
    category: 'tabs',
    kind: 'chord',
    defaultChord: 'mod+shift+]',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'epic.prev': {
    id: 'epic.prev',
    label: 'Previous tab',
    description: 'Activate the previous tab in the strip.',
    category: 'tabs',
    kind: 'chord',
    defaultChord: 'mod+shift+[',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'epic.close': {
    id: 'epic.close',
    label: 'Close active tab',
    description:
      'Close the active strip tab regardless of kind - heal, repository, history, or settings.',
    category: 'tabs',
    kind: 'chord',
    defaultChord: 'mod+shift+w',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.status-bar.toggle': {
    id: 'app.status-bar.toggle',
    label: 'Toggle status bar',
    description:
      "Send the status bar's readings to the header, and bring the same ones back on the next press.",
    category: 'app',
    kind: 'chord',
    defaultChord: null,
    secondaryChord: undefined,
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: undefined,
    desktopOnly: true,
  },
  'app.tabs.vertical.toggle': {
    id: 'app.tabs.vertical.toggle',
    label: 'Toggle vertical tabs',
    description:
      'Move the tabs from the top to a vertical strip at the left, or from either side back to the top.',
    category: 'app',
    kind: 'chord',
    defaultChord: null,
    secondaryChord: undefined,
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: undefined,
    desktopOnly: true,
  },
  // Traycer binds this to mod+ctrl+s and gives mod+b to its epic sidebar. Adamant has no such
  // panel, so the strip takes the chord a sidebar toggle is expected on.
  'app.tabs.vertical.collapse': {
    id: 'app.tabs.vertical.collapse',
    label: 'Collapse vertical tabs',
    description:
      'Collapse the vertical tab strip to its icon rail, or expand it back. Available while the tabs are at the side.',
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+b',
    secondaryChord: undefined,
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'nav.back': {
    id: 'nav.back',
    label: 'Go back',
    description: "Go back through the app's navigation history.",
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+shift+,',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'nav.forward': {
    id: 'nav.forward',
    label: 'Go forward',
    description: "Go forward through the app's navigation history.",
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+shift+.',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.history.open': {
    id: 'app.history.open',
    label: 'Open history',
    description: 'Open All heals, or focus the History tab if present.',
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+y',
    secondaryChord: undefined,
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.home.open': {
    id: 'app.home.open',
    label: 'Go to Home',
    description: 'Show the Home tab.',
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+shift+h',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.settings.open': {
    id: 'app.settings.open',
    label: 'Open settings',
    description: 'Open Settings, or focus the Settings tab if present.',
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+,',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.settings.section.byDigit': {
    id: 'app.settings.section.byDigit',
    label: 'Switch settings section by number',
    description:
      'While on the settings screen, hold the configured modifiers and press a digit to jump to that section. Settings takes precedence over the tab strip while frontmost.',
    category: 'app',
    kind: 'digit',
    defaultChord: 'alt',
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
  'app.palette.open': {
    id: 'app.palette.open',
    label: 'Open command palette',
    description:
      'Open the command palette to search commands, navigation targets, and recent actions.',
    category: 'app',
    kind: 'chord',
    defaultChord: 'mod+k',
    // The VS Code chord, for hands that already know it.
    secondaryChord: { mac: 'ctrl+shift+p', other: 'mod+shift+p' },
    terminalPolicy: 'shell',
    secondaryTerminalPolicy: 'app',
    desktopOnly: false,
  },
  // Adamant's own. Unbound by default: signing out by accident costs a device-flow round trip.
  'app.sign-out': {
    id: 'app.sign-out',
    label: 'Sign out',
    description: 'Sign out of this account, or leave the sample data session.',
    category: 'app',
    kind: 'chord',
    defaultChord: null,
    secondaryChord: undefined,
    terminalPolicy: 'app',
    secondaryTerminalPolicy: undefined,
    desktopOnly: false,
  },
}

/**
 * Whether `id` can run in this app: it is not a desktop-only action in the
 * installed mobile app, where its handler is never registered. One that
 * cannot is bound to nothing, whatever a profile stored for it: it matches no
 * key, reserves no chord, conflicts with no rebind and has no Settings row.
 * The stored chord itself is kept. (Adamant is desktop only, so today every
 * action is available; the gate stays because the callers are Traycer's.)
 */
export function isActionAvailable(id: ActionId): boolean {
  return !(ACTION_META[id].desktopOnly && isMobileApp())
}

/** The chord `id` is bound to in this app: the stored one, or none. */
export function effectiveBinding(
  bindings: Readonly<Record<ActionId, ChordString | null>>,
  id: ActionId,
): ChordString | null {
  return isActionAvailable(id) ? (bindings[id] ?? null) : null
}

export function getDefaultBindings(): Readonly<Record<ActionId, ChordString | null>> {
  const entries = ACTION_IDS.map((id) => [id, resolveActionDefaultChord(ACTION_META[id])])
  return Object.fromEntries(entries) as Record<ActionId, ChordString | null>
}
