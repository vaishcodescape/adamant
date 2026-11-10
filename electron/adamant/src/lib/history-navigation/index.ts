// Ported from traycer clients/gui-app/src/lib/history-navigation/index.ts (MIT). Traycer also
// prunes history entries whose task was closed (liveness, eligibility, prune scheduler); an
// Adamant route never dies, since a heal's tab reopens from its id, so only the Back and Forward
// state survives.
export { getHistoryController, type PersistentHistoryController } from '@/lib/persistent-history'

export {
  historyNavChromeAvailable,
  useHistoryNavAvailable,
} from '@/lib/history-navigation/use-history-nav-available'
export {
  useHistoryNavState,
  type HistoryNavState,
} from '@/lib/history-navigation/use-history-nav-state'
