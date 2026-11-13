/** Query and mutation keys for the GitHub App: whether it can be installed, and where it is. */
export const githubQueryKeys = {
  install: () => ['github', 'install'] as const,
  accountRepos: () => ['github', 'account-repos'] as const,
}

export const githubMutationKeys = {
  openInstall: () => ['mutation', 'github', 'open-install'] as const,
  checkInstallation: () => ['mutation', 'github', 'check-installation'] as const,
}
