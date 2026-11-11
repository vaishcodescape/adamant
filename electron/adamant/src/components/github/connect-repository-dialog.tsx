import { useNavigate } from '@tanstack/react-router'
import { navigateToTabIntent, repositoryTabIntent } from '@/lib/tab-navigation'
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { type GithubAccountRepo, type Repository } from '@adamant/shared'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { useDataSource } from '@/hooks/api/use-auth-status'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { resortByNameTier, searchFuzzyMatches } from '@/lib/composer/fuzzy-ranking'
import { githubQueryKeys } from '@/lib/query-keys/github'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useConnectReposStore } from '@/stores/github/connect-repos-store'

const WAIT_LIMIT = 20

type ConnectPhase =
  | { readonly kind: 'browse' }
  | { readonly kind: 'opening'; readonly repo: GithubAccountRepo }
  | { readonly kind: 'waiting'; readonly repo: GithubAccountRepo; readonly browsing: boolean }
  | { readonly kind: 'gaveUp'; readonly repo: GithubAccountRepo }

/**
 * New heal's first step: the person's GitHub repositories, and a way to put the App on one
 * so it becomes a repository this workspace can heal.
 */
export function ConnectRepositoryDialog(): ReactNode {
  const open = useConnectReposStore((state) => state.open)
  const setOpen = useConnectReposStore((state) => state.setOpen)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        layout="banded"
        className="flex max-h-[min(40rem,calc(100dvh-4rem))] flex-col overflow-hidden sm:max-w-xl"
        data-testid="connect-repository-dialog"
      >
        <DialogHeader>
          <DialogTitle>Which repository?</DialogTitle>
          <DialogDescription>
            Open its workspace to see activity, failures and changes. Automatic healing starts off;
            switch it on in the workspace or in Settings ▸ Healing.
          </DialogDescription>
        </DialogHeader>
        {open ? <ConnectRepositoryList /> : null}
      </DialogContent>
    </Dialog>
  )
}

function closeDialog(): void {
  useConnectReposStore.getState().setOpen(false)
}

function ConnectRepositoryList(): ReactNode {
  const navigate = useNavigate()
  const openRepository = (repositoryId: string): void => {
    useComposerStore.getState().setRepositoryId(repositoryId)
    closeDialog()
    navigateToTabIntent(navigate, repositoryTabIntent(repositoryId), undefined)
  }
  const source = useDataSource()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [wantedId, setWantedId] = useState<string | null>(null)
  const [phase, setPhase] = useState<ConnectPhase>({ kind: 'browse' })
  const [pollEpoch, setPollEpoch] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const list = useQuery({
    queryKey: githubQueryKeys.accountRepos(),
    queryFn: async () => {
      const bridge = desktopBridge()
      if (bridge === null) throw new Error('Connecting a repository runs in the desktop app.')
      return bridge.listGithubAccountRepos()
    },
    enabled: source === 'live',
    retry: false,
  })
  const waitingRepo = phase.kind === 'waiting' ? phase.repo : null

  useEffect(() => {
    if (waitingRepo === null || source !== 'live') return
    let cancelled = false
    let tries = 0
    const tick = async (): Promise<void> => {
      const bridge = desktopBridge()
      if (bridge === null || cancelled) return
      tries += 1
      const status = await bridge
        .getGithubInstallationStatus(waitingRepo.owner, waitingRepo.name)
        .catch(() => null)
      if (cancelled) return
      if (status !== null) {
        const refreshed = await queryClient.fetchQuery({
          queryKey: queryKeys.repositories('live'),
          queryFn: () => bridge.listRepositories(),
        })
        const match = findConnected(refreshed, waitingRepo)
        if (match !== undefined) {
          useComposerStore.getState().setRepositoryId(match.id)
          if (!cancelled) {
            closeDialog()
            navigateToTabIntent(navigate, repositoryTabIntent(match.id), undefined)
          }
          return
        }
      }
      if (tries >= WAIT_LIMIT && !cancelled) setPhase({ kind: 'gaveUp', repo: waitingRepo })
    }
    const timer = window.setInterval(() => void tick(), 3_000)
    void tick()
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [navigate, pollEpoch, queryClient, source, waitingRepo])

  if (source === 'demo') {
    return (
      <QuietNote>
        The sample session is not connected to GitHub. Sign in to connect a repository.
      </QuietNote>
    )
  }
  if (desktopBridge() === null) {
    return <QuietNote>Open the desktop app to connect a GitHub repository.</QuietNote>
  }
  // A disabled query stays pending, so a signed-out session would spin forever.
  if (source !== 'live') {
    return <QuietNote>Sign in to connect a repository.</QuietNote>
  }

  const ranked = rankRepos(list.data?.repos ?? [], query)
  const ready = ranked.filter((repo) => repo.repositoryId !== null)
  const onGithub = ranked.filter((repo) => repo.repositoryId === null)
  const active = ranked.find((repo) => repo.id === wantedId) ?? ranked[0] ?? null
  const showPanel =
    phase.kind === 'opening' ||
    phase.kind === 'gaveUp' ||
    (phase.kind === 'waiting' && !phase.browsing)
  const panelRepo = phase.kind === 'browse' ? null : phase.repo

  const choose = (repo: GithubAccountRepo): void => {
    if (repo.repositoryId !== null) {
      openRepository(repo.repositoryId)
      return
    }
    const bridge = desktopBridge()
    if (bridge === null) return
    setNote(null)
    setPhase({ kind: 'opening', repo })
    void bridge
      .connectGithubAccountRepo(repo.id)
      .then(() => {
        setPhase((current) => {
          if (current.kind === 'opening' && current.repo.id === repo.id) {
            return { kind: 'waiting', repo, browsing: false }
          }
          if (current.kind === 'browse') return { kind: 'waiting', repo, browsing: true }
          return current
        })
      })
      .catch((error: unknown) => {
        setPhase((current) =>
          current.kind === 'opening' && current.repo.id === repo.id ? { kind: 'browse' } : current,
        )
        setNote(bridgeMessage(error, 'Could not open GitHub.'))
      })
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (showPanel) return
    if (event.key === 'Enter') {
      if (active === null) return
      event.preventDefault()
      choose(active)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (ranked.length === 0) return
    event.preventDefault()
    const index = active === null ? -1 : ranked.findIndex((repo) => repo.id === active.id)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = ranked[Math.max(0, Math.min(index + step, ranked.length - 1))]
    if (next === undefined) return
    setWantedId(next.id)
    document.getElementById(rowDomId(next.id))?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showPanel && panelRepo !== null ? (
        <WaitingPanel
          repo={panelRepo}
          opening={phase.kind === 'opening'}
          gaveUp={phase.kind === 'gaveUp'}
          onBack={() => {
            if (phase.kind === 'waiting') {
              setPhase({ kind: 'waiting', repo: phase.repo, browsing: true })
              return
            }
            setPhase({ kind: 'browse' })
          }}
          onCheckAgain={() => {
            setPollEpoch((epoch) => epoch + 1)
            setPhase({ kind: 'waiting', repo: panelRepo, browsing: false })
          }}
        />
      ) : (
        <>
          <div className="shrink-0 px-5 pb-3">
            <InputGroup className="h-9!" variant="search">
              <InputGroupInput
                autoFocus
                value={query}
                placeholder="Search repositories"
                aria-label="Search repositories"
                aria-controls="connect-repository-list"
                aria-activedescendant={active === null ? undefined : rowDomId(active.id)}
                data-testid="connect-repository-search"
                onChange={(event) => {
                  setQuery(event.target.value)
                  setWantedId(null)
                }}
                onKeyDown={onSearchKeyDown}
              />
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
            </InputGroup>
            {list.data?.source === 'public' ? (
              <p className="mt-2 text-ui-xs text-muted-foreground">
                Public repositories only. <code>gh auth login</code> includes private ones.
              </p>
            ) : null}
            {list.data?.connectedError ? (
              <p className="mt-2 text-ui-xs text-destructive">{list.data.connectedError}</p>
            ) : null}
            {note === null ? null : (
              <p className="mt-2 text-ui-xs text-destructive" role="status">
                {note}
              </p>
            )}
            {phase.kind === 'waiting' && phase.browsing ? (
              <p className="mt-2 text-ui-xs text-muted-foreground" role="status">
                Still waiting for {phase.repo.owner}/{phase.repo.name}.
              </p>
            ) : null}
          </div>
          <RepositoryResults
            pending={list.isPending}
            errorMessage={
              list.isError
                ? list.error instanceof Error
                  ? list.error.message
                  : 'Could not list your GitHub repositories.'
                : null
            }
            query={query}
            ready={ready}
            onGithub={onGithub}
            activeId={active?.id ?? null}
            onActive={setWantedId}
            onChoose={choose}
            onRetry={() => void list.refetch()}
          />
        </>
      )}
    </div>
  )
}

function WaitingPanel(props: {
  readonly repo: GithubAccountRepo
  readonly opening: boolean
  readonly gaveUp: boolean
  readonly onBack: () => void
  readonly onCheckAgain: () => void
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-3 px-8 py-12 text-center">
      <p className="text-title-sm font-medium">
        {props.repo.owner}/{props.repo.name}
      </p>
      {props.gaveUp ? null : (
        <AgentSpinningDots
          className={undefined}
          testId="connect-repository-waiting"
          tone="muted"
          variant={undefined}
        />
      )}
      <p className="max-w-sm text-ui-sm text-balance text-muted-foreground" role="status">
        {props.opening
          ? 'Opening GitHub…'
          : props.gaveUp
            ? 'GitHub is still open. When the install finishes, check again.'
            : 'GitHub is open. Install Adamant on this repository, then come back.'}
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {props.gaveUp ? (
          <Button type="button" size="sm" onClick={props.onCheckAgain}>
            Check again
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={props.onBack}>
          Back to the list
        </Button>
      </div>
    </div>
  )
}

function RepositoryResults(props: {
  readonly pending: boolean
  readonly errorMessage: string | null
  readonly query: string
  readonly ready: readonly GithubAccountRepo[]
  readonly onGithub: readonly GithubAccountRepo[]
  readonly activeId: string | null
  readonly onActive: (id: string) => void
  readonly onChoose: (repo: GithubAccountRepo) => void
  readonly onRetry: () => void
}): ReactNode {
  if (props.pending) {
    return (
      <div className="flex justify-center py-16">
        <AgentSpinningDots
          className={undefined}
          testId="connect-repository-loading"
          variant={undefined}
        />
      </div>
    )
  }
  if (props.errorMessage !== null) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <p role="alert" className="text-ui-sm text-destructive">
          {props.errorMessage}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
          Try again
        </Button>
      </div>
    )
  }
  if (props.ready.length === 0 && props.onGithub.length === 0) {
    return (
      <p className="px-6 py-12 text-center text-ui-sm text-muted-foreground">
        {props.query.trim().length === 0
          ? 'No repositories on this GitHub account.'
          : 'No repository matches.'}
      </p>
    )
  }
  const grouped = props.ready.length > 0 && props.onGithub.length > 0
  return (
    <div
      id="connect-repository-list"
      role="listbox"
      aria-label="GitHub repositories"
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
      data-testid="connect-repository-list"
    >
      <RepoGroup
        label={grouped ? 'Ready' : null}
        repos={props.ready}
        activeId={props.activeId}
        onActive={props.onActive}
        onChoose={props.onChoose}
      />
      <RepoGroup
        label={grouped ? 'On GitHub' : null}
        repos={props.onGithub}
        activeId={props.activeId}
        onActive={props.onActive}
        onChoose={props.onChoose}
      />
    </div>
  )
}

function RepoGroup(props: {
  readonly label: string | null
  readonly repos: readonly GithubAccountRepo[]
  readonly activeId: string | null
  readonly onActive: (id: string) => void
  readonly onChoose: (repo: GithubAccountRepo) => void
}): ReactNode {
  if (props.repos.length === 0) return null
  return (
    <div className="pb-1">
      {props.label === null ? null : (
        <p className="px-3 pt-2 pb-1 text-overline font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {props.label}
        </p>
      )}
      <ul className="flex flex-col">
        {props.repos.map((repo) => (
          <li key={repo.id}>
            <RepositoryConnectRow
              repo={repo}
              active={repo.id === props.activeId}
              onActive={() => props.onActive(repo.id)}
              onChoose={() => props.onChoose(repo)}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}

function RepositoryConnectRow(props: {
  readonly repo: GithubAccountRepo
  readonly active: boolean
  readonly onActive: () => void
  readonly onChoose: () => void
}): ReactNode {
  const { repo } = props
  return (
    <button
      id={rowDomId(repo.id)}
      type="button"
      role="option"
      aria-selected={props.active}
      data-testid={`connect-repository-${repo.owner}-${repo.name}`}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-ui-sm',
        props.active && 'bg-foreground/5',
      )}
      onMouseEnter={props.onActive}
      onClick={props.onChoose}
    >
      <span className="min-w-0 flex-1 truncate">
        <span className="text-muted-foreground">{repo.owner}/</span>
        <span className="font-medium">{repo.name}</span>
      </span>
      {repo.private ? <span className="text-ui-xs text-muted-foreground">Private</span> : null}
      <span
        className={cn('text-ui-xs', props.active ? 'text-foreground' : 'text-muted-foreground')}
      >
        {actionLabel(repo)}
      </span>
    </button>
  )
}

function QuietNote(props: { readonly children: string }): ReactNode {
  return <p className="px-6 py-8 text-center text-ui-sm text-muted-foreground">{props.children}</p>
}

function rankRepos(repos: readonly GithubAccountRepo[], query: string): GithubAccountRepo[] {
  const trimmed = query.trim()
  const matched =
    trimmed.length === 0
      ? [...repos]
      : resortByNameTier(
          searchFuzzyMatches(
            repos,
            trimmed,
            [
              { name: 'name', weight: 2 },
              { name: 'slug', weight: 1, getFn: (repo) => `${repo.owner}/${repo.name}` },
            ],
            { adjustScore: null, compareTies: null },
          ),
          trimmed,
          (repo) => repo.name,
        ).map((match) => match.item)
  return [
    ...matched.filter((repo) => repo.repositoryId !== null),
    ...matched.filter((repo) => repo.repositoryId === null),
  ]
}

function actionLabel(repo: GithubAccountRepo): string {
  if (repo.repositoryId !== null) return 'Open workspace'
  return repo.admin ? 'Connect' : 'Request'
}

function findConnected(
  repositories: readonly Repository[],
  repo: Pick<GithubAccountRepo, 'owner' | 'name'>,
): Repository | undefined {
  return repositories.find(
    (candidate) =>
      candidate.owner.toLowerCase() === repo.owner.toLowerCase() &&
      candidate.name.toLowerCase() === repo.name.toLowerCase(),
  )
}

function rowDomId(id: string): string {
  return `connect-repository-row-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}
