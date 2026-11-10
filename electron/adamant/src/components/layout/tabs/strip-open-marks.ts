import { flattenLayoutRefs, tabRefKey } from '@/stores/tabs/layout'
import { useTabsStore } from '@/stores/tabs/store'
import { markOpenedTabs } from '@/stores/tabs/strip-motion'

/**
 * Marks the tabs that join the strip, so the strip opens their slots instead
 * of popping them in (`use-strip-entrance.ts`).
 *
 * Traycer's tab command coordinator marks each open gesture as it performs it.
 * Adamant has no coordinator: a tab joins the strip through the store, either
 * because the person opened it or because a heal started or asked for review
 * in the background, and both should arrive with the same weight. So the marks
 * are taken from the store's own change. The listener runs inside `setState`,
 * before React renders the new item, which is when the strip reads the mark.
 *
 * Installed once, on import, after the store has hydrated: the tabs a window
 * restores are already in the first state it sees, so they never animate.
 */
let installed = false

export function installStripOpenMarks(): void {
  if (installed) return
  installed = true
  useTabsStore.subscribe((state, previous) => {
    if (state.items === previous.items) return
    const known = new Set(flattenLayoutRefs(previous).map(tabRefKey))
    const opened = flattenLayoutRefs(state).filter((ref) => !known.has(tabRefKey(ref)))
    if (opened.length > 0) markOpenedTabs(opened)
  })
}

installStripOpenMarks()
