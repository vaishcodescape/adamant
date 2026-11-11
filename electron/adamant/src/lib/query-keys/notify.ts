/** Mutation keys for operating-system notifications. Nothing about them is read back. */
export const notifyMutationKeys = {
  show: () => ['mutation', 'notify', 'show'] as const,
  test: () => ['mutation', 'notify', 'test'] as const,
  openSystemSettings: () => ['mutation', 'notify', 'open-system-settings'] as const,
}
