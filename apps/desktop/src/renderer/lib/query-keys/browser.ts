/** Query and mutation keys for the in-app browser. Tabs are per window, so one list. */
export const browserQueryKeys = {
  tabs: () => ['browser', 'tabs'] as const,
}

export const browserMutationKeys = {
  createTab: () => ['mutation', 'browser', 'create-tab'] as const,
  closeTab: () => ['mutation', 'browser', 'close-tab'] as const,
  navigateTab: () => ['mutation', 'browser', 'navigate-tab'] as const,
  commandTab: () => ['mutation', 'browser', 'command-tab'] as const,
  setTabBounds: () => ['mutation', 'browser', 'set-tab-bounds'] as const,
  captureTab: () => ['mutation', 'browser', 'capture-tab'] as const,
}
