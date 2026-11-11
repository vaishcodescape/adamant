import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type GithubInstall, type GithubInstallationStatus } from '@adamant/shared'
import { useDataSource } from '@/hooks/api/use-auth-status'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'
import { githubMutationKeys, githubQueryKeys } from '@/lib/query-keys/github'

/** Why the sample session cannot install the GitHub App, shown beside its disabled button. */
export const SAMPLE_INSTALL_REASON =
  'The sample session is not connected to GitHub. Sign in to install the GitHub App.'

const NO_BRIDGE_REASON = 'Installing the GitHub App runs in the desktop app.'

function unavailable(reason: string): GithubInstall {
  return { available: false, appSlug: null, reason }
}

/** Main's sentence without the prefix Electron puts before it. */
async function fromMain<T>(call: Promise<T>, fallback: string): Promise<T> {
  try {
    return await call
  } catch (err) {
    throw new Error(bridgeMessage(err, fallback), { cause: err })
  }
}

/**
 * Whether the GitHub App can be installed from here (GET /github/install, through main). The
 * sample session and a plain browser have no API to ask, so they answer with the reason the
 * button is off; main answers the same way for an API that has no App configured.
 */
export function useGithubInstallQuery() {
  const source = useDataSource()
  return useQuery<GithubInstall>({
    queryKey: githubQueryKeys.install(source ?? 'live'),
    queryFn: () => {
      if (source === 'demo') return unavailable(SAMPLE_INSTALL_REASON)
      const bridge = desktopBridge()
      if (bridge === null) return unavailable(NO_BRIDGE_REASON)
      return fromMain(bridge.getGithubInstall(), 'Could not ask the Adamant API.')
    },
    enabled: source !== null,
    staleTime: 60_000,
    retry: false,
  })
}

/**
 * Opens the GitHub App's install page in the browser. Main fetches the address and checks its
 * shape; nothing from this window goes into it.
 */
export function useGithubInstallOpenMutation() {
  return useMutation<void, Error, void>({
    mutationKey: githubMutationKeys.openInstall(),
    mutationFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) throw new Error(NO_BRIDGE_REASON)
      await fromMain(bridge.openGithubInstall(), 'Could not open the install page.')
    },
  })
}

/**
 * Asks whether the GitHub App is installed on one repository. `null` is the API's "not
 * installed". Either answer re-reads the connected repositories: a repository that has just
 * been installed belongs in the list, and the API re-reads GitHub when it answers "not yet".
 */
export function useGithubInstallationCheckMutation() {
  const queryClient = useQueryClient()
  const source = useDataSource()
  return useMutation<
    GithubInstallationStatus | null,
    Error,
    { readonly owner: string; readonly name: string }
  >({
    mutationKey: githubMutationKeys.checkInstallation(),
    mutationFn: async ({ owner, name }) => {
      if (source !== 'live') throw new Error('The sample session has no API to ask.')
      const bridge = desktopBridge()
      if (bridge === null) throw new Error('Checking a repository runs in the desktop app.')
      return fromMain(
        bridge.getGithubInstallationStatus(owner, name),
        'Could not check that repository.',
      )
    },
    onSettled: () => {
      if (source !== null) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.repositories(source) })
      }
    },
  })
}
