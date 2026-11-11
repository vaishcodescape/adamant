/** Query and mutation keys for terminals. They are per window, so nothing scopes them further. */
export const terminalQueryKeys = {
  terminals: () => ['terminals', 'list'] as const,
  shells: () => ['terminals', 'shells'] as const,
}

export const terminalMutationKeys = {
  create: () => ['mutation', 'terminals', 'create'] as const,
  kill: () => ['mutation', 'terminals', 'kill'] as const,
  restart: () => ['mutation', 'terminals', 'restart'] as const,
  rename: () => ['mutation', 'terminals', 'rename'] as const,
}
