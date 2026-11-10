// Ported from traycer clients/gui-app/src/components/layout/tabs/use-tab-close-command.ts (MIT).
// Traycer closes through its tab command coordinator (epic sessions, drafts, split pairs); an
// Adamant tab owns nothing, so closing one is removing its ref from the strip.
import { tabRequestClose } from '@/stores/tabs/registry'
import { useTabsStore } from '@/stores/tabs/store'
import { markClosingTabs } from '@/stores/tabs/strip-motion'
import { type HeaderTab, type TabRef } from '@/stores/tabs/types'

function closeTabRef(ref: TabRef): void {
  const store = useTabsStore.getState()
  // Before the ref leaves the layout: the strip measures the slot it will close.
  markClosingTabs([ref])
  // A system tab also clears its record, so reopening it starts as a modal again.
  if (ref.kind === 'history' || ref.kind === 'settings') {
    store.closeSystemTab(ref.kind)
    return
  }
  store.dropRef(ref)
}

/** The kind decides whether to close; the store performs it. */
export function requestTabClose(tab: HeaderTab): void {
  tabRequestClose(tab, closeTabRef)
}

/**
 * Pure dispatch: route a `HeaderTab` close to the per-kind policy.
 * No UI, no routing, no neighbor pick. The orchestrator
 * (`useCloseTabFlow`) wraps this with post-close focus restoration. The
 * returned function is module-stable, so callers can pass it to
 * effect/callback dep arrays without churn.
 */
export function useTabCloseCommand(): (tab: HeaderTab) => void {
  return requestTabClose
}
