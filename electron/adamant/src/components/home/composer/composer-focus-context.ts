import { createContext, use } from 'react'

/** Puts the caret back in the prompt. Returns false when there is no editor to focus. */
export type FocusComposerEditor = () => boolean

export const ComposerFocusContext = createContext<FocusComposerEditor>(() => false)

/**
 * For a picker's `onCloseAutoFocus`: the chips sit in the prompt's toolbar so the user can keep
 * typing after choosing, which Radix's default (focus back on the chip) would interrupt.
 */
export function useFocusComposerEditor(): FocusComposerEditor {
  return use(ComposerFocusContext)
}
