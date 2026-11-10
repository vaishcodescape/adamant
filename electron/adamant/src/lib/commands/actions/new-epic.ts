// Stands in for traycer clients/gui-app/src/lib/commands/actions/new-epic.ts (MIT). In Traycer a
// new task opens a draft tab (dropped: drafts); in Adamant a repair starts from Home until the
// start page's composer lands (P2a), so "new" goes Home.
import { type KeybindingRouter } from '@/lib/keybindings/dispatch'
import { homeTabIntent } from '@/lib/tab-navigation/intents'

export function openNewEpicIntent() {
  return homeTabIntent()
}

export function openNewEpic(router: KeybindingRouter): void {
  router.navigateToTabIntent(openNewEpicIntent())
}
