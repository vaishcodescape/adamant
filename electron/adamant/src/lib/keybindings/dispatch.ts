// Ported from traycer clients/gui-app/src/lib/keybindings/dispatch.ts (MIT). Pruned to Adamant's
// actions: the chord and digit lookup, the dynamic handler registry and the leader scopes are
// Traycer's; the canvas, tile, composer, draft and Tracy handlers belong to dropped features.
import { inVisualOrder } from '@/stores/tabs/tab-visual-order-store'
import { getHeaderTabs } from '@/stores/tabs/use-header-tabs'
import { type HeaderTab } from '@/stores/tabs/types'
import { getSystemTabModalApi } from '@/stores/tabs/system-tab-modal-bridge'
import { isSettingsPath } from '@/stores/tabs/kinds/settings'
import { useKeybindingStore } from '@/stores/settings/keybinding-store'
import { requestTabClose } from '@/components/layout/tabs/use-tab-close-command'
import { tabMatchesPath, tabResolveIntent } from '@/stores/tabs/registry'
import { selectHostFocusedRef } from '@/stores/tabs/selectors'
import { useTabsStore } from '@/stores/tabs/store'
import { isHomeTabEnabled, useLayoutStore } from '@/stores/layout/layout-store'
import { useSideTabStripStore } from '@/stores/layout/side-tab-strip-store'
import { type TabNavigationIntent } from '@/lib/tab-navigation/intents'
import {
  ACTION_IDS,
  ACTION_META,
  resolveActionDefaultChord,
  resolveActionSecondaryChord,
  type ActionId,
  type TerminalPolicy,
  effectiveBinding,
} from '@/lib/keybindings/actions'
import {
  digitFromCode,
  modifierMaskFromEvent,
  modifierMaskMatches,
  type ChordString,
  type ModifierMask,
} from '@/lib/keybindings/chord'
import {
  LEADER_SCOPE_HEADER_TABS,
  LEADER_SCOPE_SETTINGS,
  type LeaderDigitSequenceState,
  getLeaderScopesTopDown,
  registerLeaderScopeAtBottom,
} from '@/lib/keybindings/leader-scope'
import { signOutOfSession } from '@/lib/commands/actions/sign-out'
import { visibleSettingsSections, type SettingsSectionId } from '@/lib/settings-sections'

export type TabActivationIntent = TabNavigationIntent

// ---------------------------------------------------------------------------
// Narrow router adapter - decouples dispatch from `@tanstack/react-router`'s
// full `AppRouter` type so tests can supply a tiny fake without reaching for
// `as unknown as AppRouter`.
// ---------------------------------------------------------------------------

export interface KeybindingRouter {
  readonly getPathname: () => string
  readonly navigateHome: () => void
  readonly navigateSettings: () => void
  /** All heals: the History modal, or its tab when one is open. */
  readonly navigateToHistory: () => void
  readonly navigateSettingsSection: (sectionId: SettingsSectionId) => void
  /**
   * Coordinated top-level tab navigation. Header tab switching must go
   * through `navigateToTabIntent` so every keybinding-triggered tab
   * activation prepares the strip before it navigates.
   */
  readonly navigateToTabIntent: (intent: TabActivationIntent) => void
  readonly goBack: () => void
  readonly goForward: () => void
  readonly isHistoryNavAvailable: () => boolean
  readonly canGoBack: () => boolean
  readonly canGoForward: () => boolean
}

// ---------------------------------------------------------------------------
// Dynamic handler registry - context-bound actions (e.g. sidebar toggle)
// can only be dispatched from inside the component tree that owns their
// state. A bridge registers on mount and unregisters on unmount; if no
// handler is registered when the chord fires, the action no-ops.
// ---------------------------------------------------------------------------

type ActionHandler = () => void

const dynamicHandlerRegistry = new Map<ActionId, ActionHandler>()

export function registerDynamicActionHandler(id: ActionId, handler: ActionHandler): () => void {
  dynamicHandlerRegistry.set(id, handler)
  return () => {
    if (dynamicHandlerRegistry.get(id) === handler) {
      dynamicHandlerRegistry.delete(id)
    }
  }
}

// ---------------------------------------------------------------------------
// Chord lookup
// ---------------------------------------------------------------------------

export interface ActionChordMatch {
  readonly actionId: ActionId
  readonly terminalPolicy: TerminalPolicy
}

export function findActionMatchForChord(chord: ChordString): ActionChordMatch | null {
  const bindings = useKeybindingStore.getState().bindings
  let defaultMatch: ActionChordMatch | null = null
  for (const id of ACTION_IDS) {
    const meta = ACTION_META[id]
    if (meta.kind !== 'chord') continue
    const binding = effectiveBinding(bindings, id)
    if (binding === null) continue
    if (binding === chord) {
      // A newly added default must not displace an existing custom binding.
      if (binding !== resolveActionDefaultChord(meta)) {
        return { actionId: id, terminalPolicy: 'app' }
      }
      defaultMatch ??= { actionId: id, terminalPolicy: meta.terminalPolicy }
    }
  }
  if (defaultMatch !== null) return defaultMatch

  for (const id of ACTION_IDS) {
    const meta = ACTION_META[id]
    if (meta.kind !== 'chord' || effectiveBinding(bindings, id) === null) {
      continue
    }
    const secondaryChord = resolveActionSecondaryChord(meta)
    if (secondaryChord === chord) {
      return {
        actionId: id,
        terminalPolicy: meta.secondaryTerminalPolicy ?? meta.terminalPolicy,
      }
    }
  }
  return null
}

export function findActionForChord(chord: ChordString): ActionId | null {
  return findActionMatchForChord(chord)?.actionId ?? null
}

// ---------------------------------------------------------------------------
// Digit action lookup - a `kind: "digit"` action fires when its modifier-only
// chord mask matches the current modifiers AND a digit key is the event's
// primary key. Resolution walks the leader-scope stack top-down: the first
// ACTIVE action (across the topmost scopes first) whose bound chord matches the
// event's modifier mask wins, and the match carries thunks for single-digit or
// sequence dispatch. Because every scope binds modifier-specific chords,
// suppression is automatically per-modifier (an `alt` event falls through a
// scope that only claims `mod`).
// ---------------------------------------------------------------------------

export interface DigitActionMatch {
  readonly actionId: ActionId
  readonly digit: number
  readonly run: () => boolean
  readonly dispatchSequence: ((digits: ReadonlyArray<number>) => boolean) | null
  readonly sequenceState: ((digits: ReadonlyArray<number>) => LeaderDigitSequenceState) | null
}

export function matchDigitAction(event: KeyboardEvent): DigitActionMatch | null {
  const digit = digitFromCode(event.code)
  if (digit === null) return null
  const mask = modifierMaskFromEvent(event)
  // Require at least one modifier - a bare digit must not hijack typing.
  if (!mask.mod && !mask.shift && !mask.alt) return null

  const bindings = useKeybindingStore.getState().bindings
  for (const scope of getLeaderScopesTopDown()) {
    for (const action of scope.actions) {
      if (!action.isActive()) continue
      const chord = bindings[action.actionId]
      if (chord === null) continue
      if (modifierMaskMatches(chord, mask)) {
        return {
          actionId: action.actionId,
          digit,
          // Fast is a toggle: reserve repeated keydowns without flipping it
          // again. Other digit actions keep their existing repeat behavior.
          run: () => action.dispatch(digit),
          dispatchSequence: action.dispatchSequence,
          sequenceState: action.sequenceState,
        }
      }
    }
  }
  return null
}

// The exact mask each hint dimension matches - `"mod"` is mod-only (no shift,
// no alt), `"alt"` is alt-only, `"modShift"` is mod+shift-only (no alt) - so a
// scope binding one dimension (e.g. the model picker's `⌘⇧` profile digit)
// never bleeds into another's hint pass (`⌘` rail, `⌥` reasoning).
const EXACT_LEADER_MASKS: Readonly<Record<'mod' | 'alt' | 'modShift', ModifierMask>> = {
  mod: { mod: true, shift: false, alt: false },
  alt: { mod: false, shift: false, alt: true },
  modShift: { mod: true, shift: true, alt: false },
}

/**
 * The scope id that currently OWNS `modifier` for visual hints, or null when no
 * active scope binds it. Mirrors `matchDigitAction`'s top-down walk but keys off
 * the modifier-only chord, so consumer badges can scope themselves to their own
 * scope (e.g. header-tab badges only light up when the header scope owns `alt`).
 */
export function resolveLeaderOwner(modifier: 'mod' | 'alt' | 'modShift'): string | null {
  const targetMask = EXACT_LEADER_MASKS[modifier]
  const bindings = useKeybindingStore.getState().bindings
  for (const scope of getLeaderScopesTopDown()) {
    for (const action of scope.actions) {
      if (!action.isActive()) continue
      const chord = bindings[action.actionId]
      if (chord === null) continue
      if (modifierMaskMatches(chord, targetMask)) return scope.id
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Base leader scopes: always-present app surfaces registered once at provider
// mount with the live router so their handlers can navigate. Later registrations
// sit higher, so settings can claim `alt` above the header when active, and
// overlays (model picker) can claim `mod`/`alt` above every base scope.
// ---------------------------------------------------------------------------

export function registerBaseLeaderScope(router: KeybindingRouter): () => void {
  const unregisterSettings = registerLeaderScopeAtBottom({
    id: LEADER_SCOPE_SETTINGS,
    actions: [
      {
        actionId: 'app.settings.section.byDigit',
        isActive: () => isSettingsScope(router.getPathname()),
        dispatch: (digit) => switchToSettingsSection(router, digitToIndex(digit)),
        dispatchSequence: null,
        sequenceState: null,
      },
    ],
  })
  const unregisterHeaderTabs = registerLeaderScopeAtBottom({
    id: LEADER_SCOPE_HEADER_TABS,
    actions: [
      {
        actionId: 'epic.switch.byDigit',
        isActive: () => true,
        dispatch: (digit) => switchToTabByIndex(router, singleDigitToTabIndex(digit)),
        dispatchSequence: (digits) => switchToTabByIndex(router, digitsToIndex(digits)),
        sequenceState: tabDigitSequenceState,
      },
    ],
  })
  return () => {
    unregisterSettings()
    unregisterHeaderTabs()
  }
}

function isSettingsScope(pathname: string): boolean {
  // The settings overlay owns the whole screen regardless of strip layout, so
  // its section digits stay live.
  if (getSystemTabModalApi()?.isOverlayActive('settings') ?? false) return true
  if (!isSettingsPath(pathname)) return false
  // Otherwise gate on the ACTUAL focused ref, not just the pathname. With
  // `[Settings | empty]` focused on the empty side, `routeBackingSide` keeps the
  // URL on /settings but the Settings tab does not own focus - an Alt-digit
  // section command must no-op instead of stealing focus back to Settings.
  return selectHostFocusedRef(useTabsStore.getState())?.kind === 'settings'
}

function digitToIndex(digit: number): number {
  return digit === 0 ? 9 : digit - 1
}

function singleDigitToTabIndex(digit: number): number {
  return digit - 1
}

function digitsToIndex(digits: ReadonlyArray<number>): number {
  const slot = Number.parseInt(digits.map((digit) => String(digit)).join(''), 10)
  return slot - 1
}

function tabDigitSequenceState(digits: ReadonlyArray<number>): LeaderDigitSequenceState {
  if (digits.length === 0 || digits[0] === 0) return 'invalid'
  const tabCount = numberedHeaderTabs().length
  const index = digitsToIndex(digits)
  if (index < 0 || index >= tabCount) return 'invalid'
  return hasLongerTabSlotWithPrefix(digits, tabCount) ? 'ambiguous' : 'exact'
}

function hasLongerTabSlotWithPrefix(digits: ReadonlyArray<number>, tabCount: number): boolean {
  const prefix = digits.map((digit) => String(digit)).join('')
  return Array.from({ length: tabCount }, (_, index) => String(index + 1)).some(
    (slot) => slot.length > prefix.length && slot.startsWith(prefix),
  )
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

type StaticHandler = (router: KeybindingRouter) => boolean

const STATIC_HANDLERS: Readonly<Partial<Record<ActionId, StaticHandler>>> = {
  // A repair starts from Home until the start page's composer lands (P2a).
  'epic.new': (r) => {
    r.navigateHome()
    return true
  },
  'epic.next': (r) => moveHeaderTabFocus(r, 1),
  'epic.prev': (r) => moveHeaderTabFocus(r, -1),
  // The strip's controller registers the dynamic handler that owns close while it is mounted;
  // this is the same close for a window that has no strip yet.
  'epic.close': (r) => closeActiveTab(r),
  // The side strip registers the dynamic handler while it is drawn; with the tabs at the top
  // there is nothing to collapse and the chord is inert.
  'app.tabs.vertical.collapse': () => toggleSideStripCollapsed(),
  'nav.back': (r) => {
    if (!r.isHistoryNavAvailable() || !r.canGoBack()) return false
    r.goBack()
    return true
  },
  'nav.forward': (r) => {
    if (!r.isHistoryNavAvailable() || !r.canGoForward()) return false
    r.goForward()
    return true
  },
  'app.history.open': (r) => {
    r.navigateToHistory()
    return true
  },
  'app.home.open': (r) => {
    if (!isHomeTabEnabled()) return false
    r.navigateHome()
    return true
  },
  'app.settings.open': (r) => {
    r.navigateSettings()
    return true
  },
  // Unbound by default. Signing out of a sample session and a live account is the same call:
  // the sample flag is cleared, then main drops the token if there is one.
  'app.sign-out': () => {
    void signOutOfSession()
    return true
  },
}

export function dispatchAction(id: ActionId, router: KeybindingRouter): boolean {
  const dynamic = dynamicHandlerRegistry.get(id)
  if (dynamic !== undefined) {
    dynamic()
    return true
  }
  const handler = STATIC_HANDLERS[id]
  return handler === undefined ? false : handler(router)
}

// Actions that are listed/rebindable here but dispatched OUTSIDE this central
// dispatcher (owned by a capture-phase hook). The provider must NOT reserve
// (preventDefault/stopPropagation) their chords, or it would swallow the key
// when the external owner is inactive. Adamant has none yet; Traycer's were its
// composer's dictation and suggestion chords.
const EXTERNALLY_HANDLED_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>()

export function isExternallyHandled(id: ActionId): boolean {
  return EXTERNALLY_HANDLED_ACTIONS.has(id)
}

// Actions whose chord must fire once per physical press, never on OS key-repeat.
// A toggle would otherwise flip rapidly while the chord is held and settle in a
// timing-dependent state. The provider still reserves the chord on repeat
// (preventDefault) but skips re-dispatch.
const REPEAT_SENSITIVE_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
  'app.status-bar.toggle',
  'app.tabs.vertical.toggle',
  'app.tabs.vertical.collapse',
  'app.palette.open',
  'app.sign-out',
])

export function isRepeatSensitiveAction(id: ActionId): boolean {
  return REPEAT_SENSITIVE_ACTIONS.has(id)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A digit opens the tab its badge is on, and next/previous step to the row
// drawn beside the current one: both follow the strip's drawn order. Home is
// drawn beside the strip, not among the tabs, so it takes no digit and no step.
function numberedHeaderTabs(): ReadonlyArray<HeaderTab> {
  return inVisualOrder(getHeaderTabs())
}

function switchToTabByIndex(router: KeybindingRouter, index: number): boolean {
  const tab = numberedHeaderTabs()[index]
  if (tab === undefined) return false
  router.navigateToTabIntent(tabResolveIntent(tab))
  return true
}

function moveHeaderTabFocus(router: KeybindingRouter, delta: -1 | 1): boolean {
  const allTabs = numberedHeaderTabs()
  if (allTabs.length === 0) return false
  const pathname = router.getPathname()
  const activeIndex = allTabs.findIndex((tab) => tabMatchesPath(tab, pathname))
  // From Home, next enters the strip at its first tab and previous at its last.
  const from = activeIndex === -1 ? (delta === 1 ? -1 : 0) : activeIndex
  const next = allTabs[(from + delta + allTabs.length) % allTabs.length]
  if (next === undefined) return false
  router.navigateToTabIntent(tabResolveIntent(next))
  return true
}

// Indexes the OFFERED sections, which is the same list the sidebar renders and
// badges - a digit means "the nth row of the rail", so a build that offers
// fewer sections must resolve the digit against the shorter list or the badge
// and the shortcut name different rows.
function switchToSettingsSection(router: KeybindingRouter, index: number): boolean {
  const section = visibleSettingsSections()[index]
  if (section === undefined) return false
  router.navigateSettingsSection(section.id)
  return true
}

/** Closes the tab the route is on and moves to the one the strip selects next, else Home. */
function closeActiveTab(router: KeybindingRouter): boolean {
  const pathname = router.getPathname()
  const active = getHeaderTabs().find((tab) => tabMatchesPath(tab, pathname))
  if (active === undefined) return false
  requestTabClose(active)
  const state = useTabsStore.getState()
  const nextItem = state.items.find((item) => item.id === state.activeItemId)
  const nextRef = nextItem === undefined ? null : selectHostFocusedRef(state)
  const next =
    nextRef === null
      ? undefined
      : getHeaderTabs().find((tab) => tab.kind === nextRef.kind && tab.id === nextRef.id)
  if (next === undefined) router.navigateHome()
  else router.navigateToTabIntent(tabResolveIntent(next))
  return true
}

function toggleSideStripCollapsed(): boolean {
  if (useLayoutStore.getState().arrangement.tabStripPlacement === 'top') return false
  const strip = useSideTabStripStore.getState()
  strip.setCollapsed(!strip.collapsed)
  return true
}
