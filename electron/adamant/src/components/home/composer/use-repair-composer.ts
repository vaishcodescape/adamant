import { useEffect, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type Repository } from '@adamant/shared'
import { type RepositoryListStatus } from '@/components/home/pickers/repository-picker'
import { useRepositoriesQuery, useRunCreateMutation } from '@/hooks/api/use-runs'
import {
  findRepository,
  isSameRepository,
  parseRepairTarget,
  repairBlockedReason,
  type RepositorySlug,
} from '@/lib/composer/repair-target'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { useComposerDraftStore, useComposerStore } from '@/stores/composer/composer-store'

const NO_REPOSITORIES: ReadonlyArray<Repository> = []

export interface RepairComposer {
  readonly draft: string
  readonly repositories: ReadonlyArray<Repository>
  readonly repositoriesStatus: RepositoryListStatus
  readonly repositoriesError: string | null
  /** The repository the heal would run against, or null while one still has to be chosen. */
  readonly selected: Repository | null
  /** Why Send is unavailable, or null when the heal can start. */
  readonly blockedReason: string | null
  readonly starting: boolean
  /** The server's message for the last failed start, until the text or repository changes. */
  readonly startError: string | null
  /** A link in the text names a repository that is not one of the connected ones. */
  readonly unconnectedLink: RepositorySlug | null
  readonly setDraft: (text: string) => void
  readonly selectRepository: (repository: Repository) => void
  readonly retryRepositories: () => void
  readonly start: () => void
}

export function useRepairComposer(): RepairComposer {
  const navigate = useNavigate()
  const repositoriesQuery = useRepositoriesQuery()
  const createRun = useRunCreateMutation()
  const draft = useComposerDraftStore((state) => state.drafts.repair)
  const storedRepositoryId = useComposerStore((state) => state.repositoryId)
  const setRepositoryId = useComposerStore((state) => state.setRepositoryId)

  // A start can outlive Home: the user may open another tab while the API answers. The draft
  // is cleared either way, but only a Home that is still on screen follows the heal to its tab.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const repositories = repositoriesQuery.data ?? NO_REPOSITORIES
  // A failed refetch keeps the last list, and a list the user can pick from is `ready`.
  let repositoriesStatus: RepositoryListStatus = 'loading'
  if (repositoriesQuery.data !== undefined) repositoriesStatus = 'ready'
  else if (repositoriesQuery.isError) repositoriesStatus = 'error'

  const remembered = repositories.find((repository) => repository.id === storedRepositoryId) ?? null
  // With one connected repository there is nothing to choose, so it is the choice.
  const only = repositories.length === 1 ? (repositories[0] ?? null) : null
  const selected = remembered ?? only

  const target = parseRepairTarget(draft)
  const linkedRepository = findRepository(repositories, target.repository)
  const starting = createRun.isPending

  const setDraft = (text: string): void => {
    useComposerDraftStore.getState().setDraft('repair', text)
    if (createRun.isError) createRun.reset()
    // A link selects its repository once, when it arrives. Re-applying it on every later
    // keystroke would undo a repository the user chose by hand after pasting.
    const linked = parseRepairTarget(text).repository
    if (linked === null || isSameRepository(linked, target.repository)) return
    const match = findRepository(repositories, linked)
    if (match !== null) setRepositoryId(match.id)
  }

  const start = (): void => {
    if (selected === null || target.sha === null || starting) return
    // Remember a choice that was only implied (the single connected repository).
    setRepositoryId(selected.id)
    createRun.mutateAsync({ repositoryId: selected.id, sourceSha: target.sha }).then(
      (run) => {
        useComposerDraftStore.getState().setDraft('repair', '')
        if (mounted.current) navigateToTabIntent(navigate, healTabIntent(run.id), undefined)
      },
      // The mutation keeps the error, and the composer shows it under the card with the text
      // still in place.
      () => undefined,
    )
  }

  return {
    draft,
    repositories,
    repositoriesStatus,
    repositoriesError: repositoriesQuery.isError ? repositoriesQuery.error.message : null,
    selected,
    blockedReason: repairBlockedReason({
      hasRepository: selected !== null,
      sha: target.sha,
      starting,
    }),
    starting,
    startError: createRun.isError ? createRun.error.message : null,
    unconnectedLink:
      repositoriesStatus === 'ready' && target.repository !== null && linkedRepository === null
        ? target.repository
        : null,
    setDraft,
    selectRepository: (repository) => {
      setRepositoryId(repository.id)
      if (createRun.isError) createRun.reset()
    },
    retryRepositories: () => void repositoriesQuery.refetch(),
    start,
  }
}
