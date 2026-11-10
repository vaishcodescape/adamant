// Ported from traycer clients/gui-app/src/stores/settings/settings-store.ts (MIT). Pruned to the
// fields Adamant's settings panels and theme pipeline read: theme, fonts, terminal preview,
// pointer cursors, prevent sleep and the worktree branch prefix. Composer, office view, artifact
// icon, voice, browser, tile placement, diff viewer, chat dock, chime and soundtrack fields
// belong to features that are not ported.
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { useThemeLibraryStore } from '@/stores/settings/theme-library-store'
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  localSettingsStorage,
  persistKey,
  STORE_KEYS,
} from '@/lib/persist'
import { DEFAULT_THEME_PRESET, type ThemePreset } from '@/lib/theme-presets'
import { worktreeBranchPrefixError } from '@/lib/worktree/worktree-branch-prefix-validation'

export type ThemeMode = 'system' | 'light' | 'dark'

export type TerminalCursorStyle = 'block' | 'bar' | 'underline'

export const DEFAULT_TERMINAL_CURSOR_STYLE: TerminalCursorStyle = 'block'
export const DEFAULT_TERMINAL_CURSOR_BLINK = true

// Shape drawn when the terminal loses focus (xterm's `cursorInactiveStyle`,
// which never blinks). Bar/underline mirror the chosen shape so the cursor
// keeps its identity on blur; block falls back to a hollow outline so an
// unfocused pane stays visually distinct from a focused non-blinking block.
export type TerminalInactiveCursorStyle = TerminalCursorStyle | 'outline' | 'none'

export function inactiveCursorStyleFor(style: TerminalCursorStyle): TerminalInactiveCursorStyle {
  return style === 'block' ? 'outline' : style
}

// Default font sizes, shared with the Appearance panel so its reset-to-default
// affordance and the store's initial state stay a single source of truth.
export const DEFAULT_UI_FONT_SIZE = 15
export const DEFAULT_CODE_FONT_SIZE = 12

// Default worktree branch prefix, shared with the General panel so its
// reset-to-default affordance and the store's initial state stay a single
// source of truth. Adamant's own heal agent pushes `adamant/{run_id}`, so local
// worktrees take a prefix that can never collide with it.
export const DEFAULT_WORKTREE_BRANCH_PREFIX = 'adamant-local/'

export interface SettingsState {
  theme: ThemeMode
  themePreset: ThemePreset
  preventSleepWhileRunning: boolean
  pointerCursors: boolean
  uiFontSize: number
  codeFontSize: number
  /** `null` uses the stylesheet default stack. */
  uiFontFamily: string | null
  codeFontFamily: string | null
  /** `null` follows the code font. */
  terminalFontFamily: string | null
  terminalFontSize: number | null
  terminalCursorStyle: TerminalCursorStyle
  terminalCursorBlink: boolean
  worktreeBranchPrefix: string
  setTheme: (theme: ThemeMode) => void
  setThemePreset: (preset: ThemePreset) => void
  setPreventSleepWhileRunning: (value: boolean) => void
  setPointerCursors: (value: boolean) => void
  setUiFontSize: (value: number) => void
  setCodeFontSize: (value: number) => void
  setUiFontFamily: (value: string | null) => void
  setCodeFontFamily: (value: string | null) => void
  setTerminalFontFamily: (value: string | null) => void
  setTerminalFontSize: (value: number | null) => void
  setTerminalCursorStyle: (value: TerminalCursorStyle) => void
  setTerminalCursorBlink: (value: boolean) => void
  setWorktreeBranchPrefix: (value: string) => void
}

type PersistedSettingsState = Pick<
  SettingsState,
  | 'theme'
  | 'themePreset'
  | 'preventSleepWhileRunning'
  | 'pointerCursors'
  | 'uiFontSize'
  | 'codeFontSize'
  | 'uiFontFamily'
  | 'codeFontFamily'
  | 'terminalFontFamily'
  | 'terminalFontSize'
  | 'terminalCursorStyle'
  | 'terminalCursorBlink'
  | 'worktreeBranchPrefix'
>

type SetFn = (update: (state: SettingsState) => Partial<SettingsState> | SettingsState) => void

function makeSetter<K extends keyof SettingsState>(
  set: SetFn,
  key: K,
): (value: SettingsState[K]) => void {
  return (value) => {
    set((s) => (s[key] === value ? s : { [key]: value }))
  }
}

function makeClampedFontSizeSetter<K extends 'uiFontSize' | 'codeFontSize'>(
  set: SetFn,
  key: K,
  clamp: (value: number) => number,
): (value: number) => void {
  return (value) => {
    const next = clamp(value)
    set((s) => (s[key] === next ? s : { [key]: next }))
  }
}

// The UI font size scales the root font-size, so it is capped tighter than
// code/terminal sizes - anything above 20px starts breaking layout.
function clampUiFontSize(value: number): number {
  return Math.max(10, Math.min(20, Math.round(value)))
}

function clampCodeFontSize(value: number): number {
  return Math.max(10, Math.min(24, Math.round(value)))
}

function partializeSettingsState(state: SettingsState): PersistedSettingsState {
  return {
    theme: state.theme,
    themePreset: state.themePreset,
    preventSleepWhileRunning: state.preventSleepWhileRunning,
    pointerCursors: state.pointerCursors,
    uiFontSize: state.uiFontSize,
    codeFontSize: state.codeFontSize,
    uiFontFamily: state.uiFontFamily,
    codeFontFamily: state.codeFontFamily,
    terminalFontFamily: state.terminalFontFamily,
    terminalFontSize: state.terminalFontSize,
    terminalCursorStyle: state.terminalCursorStyle,
    terminalCursorBlink: state.terminalCursorBlink,
    worktreeBranchPrefix: state.worktreeBranchPrefix,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'system',
      themePreset: DEFAULT_THEME_PRESET,
      preventSleepWhileRunning: false,
      pointerCursors: true,
      uiFontSize: DEFAULT_UI_FONT_SIZE,
      codeFontSize: DEFAULT_CODE_FONT_SIZE,
      uiFontFamily: null,
      codeFontFamily: null,
      terminalFontFamily: null,
      terminalFontSize: null,
      terminalCursorStyle: DEFAULT_TERMINAL_CURSOR_STYLE,
      terminalCursorBlink: DEFAULT_TERMINAL_CURSOR_BLINK,
      worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
      setTheme: makeSetter(set, 'theme'),
      setThemePreset: (themePreset) => {
        if (useThemeLibraryStore.getState().clearSelection()) set({ themePreset })
      },
      setPreventSleepWhileRunning: makeSetter(set, 'preventSleepWhileRunning'),
      setPointerCursors: makeSetter(set, 'pointerCursors'),
      setUiFontSize: makeClampedFontSizeSetter(set, 'uiFontSize', clampUiFontSize),
      setCodeFontSize: makeClampedFontSizeSetter(set, 'codeFontSize', clampCodeFontSize),
      setUiFontFamily: makeSetter(set, 'uiFontFamily'),
      setCodeFontFamily: makeSetter(set, 'codeFontFamily'),
      setTerminalFontFamily: makeSetter(set, 'terminalFontFamily'),
      setTerminalFontSize: (value) => {
        const next = value === null ? null : clampCodeFontSize(value)
        set((s) => (s.terminalFontSize === next ? s : { terminalFontSize: next }))
      },
      setTerminalCursorStyle: makeSetter(set, 'terminalCursorStyle'),
      setTerminalCursorBlink: makeSetter(set, 'terminalCursorBlink'),
      setWorktreeBranchPrefix: makeSetter(set, 'worktreeBranchPrefix'),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.settings)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: partializeSettingsState,
      // Defensive re-derivation of `worktreeBranchPrefix` on every rehydration:
      // a hand-edited or otherwise corrupted value would otherwise rehydrate
      // verbatim (the default shallow merge takes persisted fields as-is) and
      // flow straight into branch composition.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState) ? persistedState : {}
        const merged: SettingsState = { ...currentState, ...persisted }
        return {
          ...merged,
          worktreeBranchPrefix:
            typeof merged.worktreeBranchPrefix === 'string' &&
            worktreeBranchPrefixError(merged.worktreeBranchPrefix) === null
              ? merged.worktreeBranchPrefix
              : DEFAULT_WORKTREE_BRANCH_PREFIX,
        }
      },
    },
  ),
)

export function initSettingsCrossWindowSync(): void {
  installCrossWindowRehydrate(useSettingsStore, persistKey(STORE_KEYS.settings))
}
