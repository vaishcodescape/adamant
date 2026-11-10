// Stands in for traycer clients/gui-app/src/stores/notifications/notification-indicator-state.ts
// (MIT). The indicator state is Traycer's; where it comes from is Adamant's. Traycer folds host and
// cloud notification feeds per epic and chat; a heal's indicator is a function of its run status
// and whether the user has looked at it since it finished (`use-heal-activity.ts`).

export interface NotificationIndicatorState {
  readonly unreadFailure: boolean
  readonly unreadNonTerminalFailure?: boolean
  readonly unreadTerminalFailure?: boolean
  readonly pendingFork: boolean
  readonly pendingApproval: boolean
  readonly pendingInterview: boolean
  readonly unreadDone: boolean
}

export const EMPTY_NOTIFICATION_INDICATOR_STATE: NotificationIndicatorState = {
  unreadFailure: false,
  unreadNonTerminalFailure: false,
  unreadTerminalFailure: false,
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadDone: false,
}

export function indicatorNeedsAttention(state: NotificationIndicatorState): boolean {
  return state.pendingApproval || state.pendingInterview || state.unreadFailure
}
