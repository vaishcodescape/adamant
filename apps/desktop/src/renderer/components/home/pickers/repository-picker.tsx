import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, FolderGit2, Search } from 'lucide-react'
import { type Repository } from '@adamant/desktop-contract'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { NarrowOnlyTooltip } from '@/components/home/toolbar/narrow-only-tooltip'
import { ToolbarMenuPill } from '@/components/home/toolbar/toolbar-buttons'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { resortByNameTier, searchFuzzyMatches } from '@/lib/composer/fuzzy-ranking'
import { cn } from '@/lib/utils'

/** Where the repository list stands: still loading, failed, or answered (possibly empty). */
export type RepositoryListStatus = 'loading' | 'error' | 'ready'

interface RepositoryPickerProps {
  readonly repositories: ReadonlyArray<Repository>
  readonly status: RepositoryListStatus
  /** The server's message when `status` is `error`. */
  readonly errorMessage: string | null
  readonly selected: Repository | null
  readonly disabled: boolean
  readonly onSelect: (repository: Repository) => void
  readonly onRetry: () => void
  readonly onOpenRepositorySettings: () => void
}

const NO_REPOSITORIES = 'No repositories are connected yet'

function repositorySlug(repository: Repository): string {
  return `${repository.owner}/${repository.name}`
}

function searchRepositories(
  repositories: ReadonlyArray<Repository>,
  query: string,
): ReadonlyArray<Repository> {
  if (query.length === 0) return repositories
  // The name carries the weight; the slug lets `owner/na` and an owner on its own match too.
  const matches = searchFuzzyMatches(
    repositories,
    query,
    [
      { name: 'name', weight: 2 },
      { name: 'slug', weight: 1, getFn: repositorySlug },
    ],
    { adjustScore: null, compareTies: null },
  )
  return resortByNameTier(matches, query, (repository) => repository.name).map(
    (match) => match.item,
  )
}

/** The Repository chip: which connected repository the heal runs against. */
export function RepositoryPicker(props: RepositoryPickerProps): ReactNode {
  const { selected, status } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const focusEditor = useFocusComposerEditor()
  // Set by the empty state's Settings button for the close it causes, so that close does not
  // pull focus back to the prompt behind the Settings surface it just opened.
  const openingSettingsRef = useRef(false)
  const label = selected === null ? 'Repository' : repositorySlug(selected)
  const accessibleLabel = selected === null ? 'Choose a repository' : `Repository: ${label}`

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // Every open starts from the whole list, not from the last search.
        if (next) setQuery('')
      }}
    >
      <NarrowOnlyTooltip label={accessibleLabel}>
        <PopoverTrigger asChild>
          <ToolbarMenuPill
            aria-label={accessibleLabel}
            label={label}
            disabled={props.disabled}
            data-testid="composer-repository"
            // The one chip whose label is user data and can be long, so it gets a wider cap.
            className="max-w-[min(50cqw,18rem)]"
            icon={
              status === 'loading' ? (
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <MutedAgentSpinner />
                </span>
              ) : (
                <FolderGit2 className="size-4 shrink-0" />
              )
            }
          />
        </PopoverTrigger>
      </NarrowOnlyTooltip>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        role="dialog"
        aria-label="Choose a repository"
        layout="bare"
        className="w-[min(86vw,24rem)] overflow-hidden"
        onCloseAutoFocus={(event) => {
          if (openingSettingsRef.current) {
            openingSettingsRef.current = false
            event.preventDefault()
            return
          }
          if (focusEditor()) event.preventDefault()
        }}
        onEscapeKeyDown={(event) => {
          // The first Escape clears a search; the second closes the picker.
          if (query.trim().length === 0) return
          event.preventDefault()
          setQuery('')
        }}
      >
        <RepositoryPickerBody
          repositories={props.repositories}
          status={status}
          errorMessage={props.errorMessage}
          selectedId={selected?.id ?? null}
          query={query}
          onQueryChange={setQuery}
          onSelect={(repository) => {
            props.onSelect(repository)
            setOpen(false)
          }}
          onRetry={props.onRetry}
          onOpenRepositorySettings={() => {
            openingSettingsRef.current = true
            setOpen(false)
            props.onOpenRepositorySettings()
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

interface RepositoryPickerBodyProps {
  readonly repositories: ReadonlyArray<Repository>
  readonly status: RepositoryListStatus
  readonly errorMessage: string | null
  readonly selectedId: string | null
  readonly query: string
  readonly onQueryChange: (query: string) => void
  readonly onSelect: (repository: Repository) => void
  readonly onRetry: () => void
  readonly onOpenRepositorySettings: () => void
}

function RepositoryPickerBody(props: RepositoryPickerBodyProps): ReactNode {
  const { repositories, status, selectedId, query } = props
  const idPrefix = useId()
  const listboxId = `${idPrefix}-list`
  // The row the arrow keys or the pointer last named. It is only a wish: a search can filter it
  // away, in which case the selected repository, or else the first match, is active instead.
  const [wantedId, setWantedId] = useState<string | null>(null)
  const trimmedQuery = query.trim()
  const rows = searchRepositories(repositories, trimmedQuery)
  const active =
    rows.find((row) => row.id === wantedId) ??
    rows.find((row) => row.id === selectedId) ??
    rows[0] ??
    null
  const rowElementId = (repositoryId: string): string =>
    `${idPrefix}-row-${repositoryId.replace(/[^a-zA-Z0-9_-]/g, '_')}`

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      if (active === null) return
      event.preventDefault()
      props.onSelect(active)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (rows.length === 0) return
    event.preventDefault()
    const index = active === null ? -1 : rows.findIndex((row) => row.id === active.id)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = rows[Math.max(0, Math.min(index + step, rows.length - 1))]
    if (next === undefined) return
    setWantedId(next.id)
    document.getElementById(rowElementId(next.id))?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <>
      <div className="shrink-0 border-b p-2">
        <InputGroup className="h-9!" variant="search">
          <InputGroupInput
            value={query}
            placeholder="Search repositories"
            aria-label="Search repositories"
            aria-controls={active === null ? undefined : listboxId}
            aria-activedescendant={active === null ? undefined : rowElementId(active.id)}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
      </div>
      {rows.length > 0 ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Connected repositories"
          className="flex max-h-64 min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1"
        >
          {rows.map((repository) => (
            <RepositoryRow
              key={repository.id}
              id={rowElementId(repository.id)}
              repository={repository}
              selected={repository.id === selectedId}
              active={active !== null && repository.id === active.id}
              onActive={setWantedId}
              onSelect={props.onSelect}
            />
          ))}
        </div>
      ) : (
        // Outside the listbox: a listbox holds options, and none of these states is one.
        <div className="p-1">
          <RepositoryListState
            status={status}
            errorMessage={props.errorMessage}
            query={repositories.length === 0 ? '' : trimmedQuery}
            onRetry={props.onRetry}
            onOpenRepositorySettings={props.onOpenRepositorySettings}
          />
        </div>
      )}
    </>
  )
}

function RepositoryRow(props: {
  readonly id: string
  readonly repository: Repository
  readonly selected: boolean
  readonly active: boolean
  readonly onActive: (repositoryId: string) => void
  readonly onSelect: (repository: Repository) => void
}): ReactNode {
  const { repository, selected, active } = props
  return (
    <button
      id={props.id}
      type="button"
      role="option"
      aria-selected={selected}
      data-active={active}
      data-selected={selected}
      className={cn(
        'group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ui-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
        // Hover/keyboard active: subtle, transient feedback.
        active && 'bg-accent/30',
        // Selected: the persistent state. Listed last so it wins over the active fill.
        selected && 'bg-accent/70',
      )}
      onMouseEnter={() => props.onActive(repository.id)}
      onFocus={() => props.onActive(repository.id)}
      onClick={() => props.onSelect(repository)}
    >
      <span className="min-w-0 flex-1 truncate leading-5">
        <span className="text-muted-foreground">{repository.owner}/</span>
        <span className="font-medium">{repository.name}</span>
      </span>
      <span className="max-w-[40%] shrink-0 truncate text-ui-xs text-muted-foreground">
        {repository.defaultBranch}
      </span>
      {selected ? (
        <Check className="size-4 shrink-0 text-primary" />
      ) : (
        <span className="size-4 shrink-0" />
      )}
    </button>
  )
}

/** What the list shows instead of rows: loading, the load error, no repositories, no matches. */
function RepositoryListState(props: {
  readonly status: RepositoryListStatus
  readonly errorMessage: string | null
  /** The search that matched nothing, or empty when there is nothing to search. */
  readonly query: string
  readonly onRetry: () => void
  readonly onOpenRepositorySettings: () => void
}): ReactNode {
  if (props.status === 'loading') {
    return (
      <div className="flex items-center justify-center px-3 py-6">
        <MutedAgentSpinner />
      </div>
    )
  }
  if (props.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 px-2 py-3">
        <p role="alert" className="text-ui-xs text-pretty text-destructive">
          {props.errorMessage ?? 'Could not load your repositories.'}
        </p>
        <Button variant="outline" size="xs" onClick={props.onRetry}>
          Try again
        </Button>
      </div>
    )
  }
  if (props.query.length > 0) {
    return (
      <p className="px-2 py-3 text-ui-xs text-muted-foreground">
        No connected repository matches “{props.query}”.
      </p>
    )
  }
  return (
    <div className="flex flex-col items-start gap-2 px-2 py-3">
      <p className="text-ui-xs text-muted-foreground">{NO_REPOSITORIES}</p>
      <Button variant="outline" size="xs" onClick={props.onOpenRepositorySettings}>
        Open repository settings
      </Button>
    </div>
  )
}
