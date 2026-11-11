import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Copy, File as FileIcon, Folder, FolderOpen, RefreshCw, Search } from 'lucide-react'
import { type DirectoryListing } from '@adamant/shared'
import { useCopyText } from '@/components/auth/use-copy-text'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { PANEL_NOTE_CLASS } from '@/components/workspace/workspace-empty'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { TreeChevron, TreeChevronSpacer } from '@/components/ui/tree-chevron'
import {
  useWorkspaceFileReveal,
  useWorkspaceFilesRefresh,
  useWorkspaceSearchQuery,
} from '@/hooks/api/use-workspace-files'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { cn } from '@/lib/utils'
import { fileTreeRows, type DirectoryState, type FileTreeRow } from '@/lib/workspace/file-tree-rows'
import {
  useExpandedDirectories,
  useWorkspaceViewStore,
} from '@/stores/workspace-view/workspace-view-store'

const ROW_CLASS =
  'flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring'
const INDENT_REM = 0.75
// Search waits for a pause in typing, so each keystroke does not run git.
const SEARCH_DELAY_MS = 150

function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [value])
  return settled
}

/** The absolute path of a file in the folder, for Copy path. */
function absolutePath(folderPath: string, relative: string): string {
  const separator = folderPath.includes('\\') && !folderPath.includes('/') ? '\\' : '/'
  return `${folderPath.replace(/[\\/]+$/, '')}${separator}${relative.split('/').join(separator)}`
}

/**
 * The folder's files as git sees them: tracked, and untracked but not ignored, so nothing
 * under `node_modules` or `.git` is ever listed. A folder is read when it is opened. Typing in
 * the search box lists matching paths instead of the tree.
 */
export function FilesPanel(props: {
  readonly workspaceKey: string
  readonly folderPath: string
  readonly actions: WorkspaceActions
  /** The search box, so the Open Files shortcut can put the caret in it. */
  readonly searchRef: Ref<HTMLInputElement>
  /** The file the canvas is showing, so its row is marked and scrolled into view. */
  readonly activePath: string | null
}): ReactNode {
  // Taken apart: a prop passed on as a `ref` makes the compiler treat the whole props object as
  // one, and refuse its other fields during render.
  const { workspaceKey, folderPath, actions, searchRef, activePath } = props
  const [query, setQuery] = useState('')
  const settled = useDebounced(query)
  const searching = query.trim().length > 0
  return (
    <div data-testid="workspace-files-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-2 pb-1.5">
        <InputGroup className="h-8!" variant="search">
          <InputGroupInput
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Search by path"
            aria-label="Search files by path"
            data-testid="workspace-files-search"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query !== '') {
                event.preventDefault()
                setQuery('')
              }
            }}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {searching ? (
          <SearchResults
            folderPath={folderPath}
            query={settled}
            actions={actions}
            activePath={activePath}
          />
        ) : (
          <FileTree
            workspaceKey={workspaceKey}
            folderPath={folderPath}
            actions={actions}
            activePath={activePath}
          />
        )}
      </div>
    </div>
  )
}

/** The Files header's refresh, which reads every open folder again. */
export function FilesPanelActions(props: { readonly folderPath: string }): ReactNode {
  const refresh = useWorkspaceFilesRefresh()
  return (
    <TooltipWrapper label="Refresh files" side="bottom" sideOffset={4} align="end">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Refresh files"
        onClick={() => refresh(props.folderPath)}
      >
        <RefreshCw className="size-4" />
      </Button>
    </TooltipWrapper>
  )
}

function FileTree(props: {
  readonly workspaceKey: string
  readonly folderPath: string
  readonly actions: WorkspaceActions
  readonly activePath: string | null
}): ReactNode {
  const { folderPath, workspaceKey } = props
  const expandedList = useExpandedDirectories(workspaceKey)
  const toggleDirectory = useWorkspaceViewStore((state) => state.toggleDirectory)
  const expanded = new Set(expandedList)
  const directories = ['', ...expandedList]
  const listings = useQueries({
    queries: directories.map((directory) => ({
      queryKey: filesQueryKeys.directory(folderPath, directory),
      queryFn: async (): Promise<DirectoryListing> => {
        const bridge = desktopBridge()
        if (bridge === null) throw new Error('Folders are available in the desktop app.')
        try {
          return await bridge.listWorkspaceDirectory(folderPath, directory)
        } catch (err) {
          throw new Error(bridgeMessage(err, 'Could not list the files.'), { cause: err })
        }
      },
      staleTime: 60_000,
      retry: false,
    })),
  })
  const byDirectory = new Map(directories.map((directory, index) => [directory, listings[index]]))
  const read = (directory: string): DirectoryState => {
    const query = byDirectory.get(directory)
    if (query?.data !== undefined) return { state: 'ready', listing: query.data }
    if (query?.isError === true) return { state: 'error' }
    return { state: 'loading' }
  }
  const top = byDirectory.get('')
  if (top?.isError === true) {
    return (
      <p role="alert" className={cn(PANEL_NOTE_CLASS, 'text-destructive')}>
        {top.error.message}
      </p>
    )
  }
  if (top?.data !== undefined && top.data.entries.length === 0) {
    return <p className={PANEL_NOTE_CLASS}>This folder has no files git can see.</p>
  }
  const rows = fileTreeRows(read, expanded)
  return (
    <ul role="tree" aria-label="Files" className="flex flex-col">
      {rows.map((row) => (
        <TreeRowView
          key={rowKey(row)}
          row={row}
          folderPath={folderPath}
          actions={props.actions}
          selected={row.kind === 'entry' && row.entry.path === props.activePath}
          onToggle={(directory) => toggleDirectory(workspaceKey, directory)}
        />
      ))}
    </ul>
  )
}

function rowKey(row: FileTreeRow): string {
  return row.kind === 'entry' ? `entry:${row.entry.path}` : `${row.kind}:${row.directory}`
}

function TreeRowView(props: {
  readonly row: FileTreeRow
  readonly folderPath: string
  readonly actions: WorkspaceActions
  readonly selected: boolean
  readonly onToggle: (directory: string) => void
}): ReactNode {
  const { row, selected } = props
  const rowRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const indent = { paddingLeft: `${String(0.5 + row.depth * INDENT_REM)}rem` }
  if (row.kind === 'loading') {
    return (
      <li aria-hidden className="flex h-7 items-center" style={indent}>
        <Skeleton className="h-3 w-24" />
      </li>
    )
  }
  if (row.kind === 'error' || row.kind === 'truncated') {
    return (
      <li className="flex h-7 items-center text-ui-xs text-muted-foreground" style={indent}>
        {row.kind === 'error'
          ? 'This folder could not be read.'
          : 'This folder holds more files than are listed. Search by path to find one.'}
      </li>
    )
  }
  const { entry } = row
  const directory = entry.kind === 'directory'
  const Icon = directory ? (row.expanded ? FolderOpen : Folder) : FileIcon
  return (
    <li
      role="treeitem"
      aria-expanded={directory ? row.expanded : undefined}
      aria-selected={selected}
    >
      <EntryMenu folderPath={props.folderPath} path={entry.path} isFile={!directory}>
        <button
          ref={rowRef}
          type="button"
          data-testid="workspace-file-row"
          data-kind={entry.kind}
          data-active={selected ? 'true' : 'false'}
          className={cn(ROW_CLASS, selected && 'bg-foreground/10')}
          style={indent}
          onClick={() =>
            directory ? props.onToggle(entry.path) : props.actions.openFile(entry.path)
          }
        >
          {directory ? (
            <TreeChevron expanded={row.expanded} onToggle={undefined} />
          ) : (
            <TreeChevronSpacer />
          )}
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        </button>
      </EntryMenu>
    </li>
  )
}

function SearchResults(props: {
  readonly folderPath: string
  readonly query: string
  readonly actions: WorkspaceActions
  readonly activePath: string | null
}): ReactNode {
  const search = useWorkspaceSearchQuery(props.folderPath, props.query)
  if (search.isError) {
    return (
      <p role="alert" className={cn(PANEL_NOTE_CLASS, 'text-destructive')}>
        {search.error.message}
      </p>
    )
  }
  if (search.data === undefined) return <p className={PANEL_NOTE_CLASS}>Searching…</p>
  if (search.data.paths.length === 0) {
    return <p className={PANEL_NOTE_CLASS}>No files match “{props.query.trim()}”.</p>
  }
  return (
    <ul aria-label="Matching files" className="flex flex-col">
      {search.data.paths.map((path) => (
        <li key={path}>
          <EntryMenu folderPath={props.folderPath} path={path} isFile>
            <SearchHit
              path={path}
              active={path === props.activePath}
              onOpen={props.actions.openFile}
            />
          </EntryMenu>
        </li>
      ))}
      {search.data.truncated ? (
        <li className="px-2 py-1.5 text-ui-xs text-muted-foreground">
          More files match. Type more of the path to narrow it.
        </li>
      ) : null}
    </ul>
  )
}

/** One search hit. The open file stays marked, and is scrolled into view. */
function SearchHit(props: {
  readonly path: string
  readonly active: boolean
  readonly onOpen: (path: string) => void
}): ReactNode {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (props.active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [props.active])
  return (
    <button
      ref={ref}
      type="button"
      data-active={props.active ? 'true' : 'false'}
      className={cn(ROW_CLASS, 'pl-2', props.active && 'bg-foreground/10')}
      onClick={() => props.onOpen(props.path)}
    >
      <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs">
        {props.path}
      </StartTruncatedText>
    </button>
  )
}

/** Right-click on a file or folder: copy its path, and show a file in the file manager. */
function EntryMenu(props: {
  readonly folderPath: string
  readonly path: string
  readonly isFile: boolean
  readonly children: ReactNode
}): ReactNode {
  const { copy } = useCopyText()
  const reveal = useWorkspaceFileReveal()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{props.children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        <ContextMenuItem onSelect={() => copy(absolutePath(props.folderPath, props.path))}>
          <Copy aria-hidden />
          Copy path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copy(props.path)}>
          <Copy aria-hidden />
          Copy relative path
        </ContextMenuItem>
        {props.isFile ? (
          <ContextMenuItem onSelect={() => reveal(props.folderPath, props.path)}>
            <FolderOpen aria-hidden />
            Reveal in file manager
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
