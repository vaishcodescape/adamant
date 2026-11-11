import { type KeybindingRouter } from '@/lib/keybindings/dispatch'
import { homeTabIntent } from '@/lib/tab-navigation/intents'

export function openNewEpicIntent() {
  return homeTabIntent()
}

export function openNewEpic(router: KeybindingRouter): void {
  router.navigateToTabIntent(openNewEpicIntent())
}
