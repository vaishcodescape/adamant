// Ported from traycer clients/gui-app/src/lib/commands/actions/index.ts (MIT): the actions the
// palette and the UI both call. Chat, duplicate-tab and open-into-pane actions are dropped.
export { openNewEpic, openNewEpicIntent } from './new-epic'
export { goBack, goForward, type HistoryNavRouter } from './history-navigation'
export {
  ensureHistoryTab,
  ensureSettingsTab,
  resolveHistoryTabIntent,
  resolveSettingsTabIntent,
  type OpenSettingsOpts,
} from './open-system-tab'
