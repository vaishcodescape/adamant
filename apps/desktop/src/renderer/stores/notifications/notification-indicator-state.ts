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
