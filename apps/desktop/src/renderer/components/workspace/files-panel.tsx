import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { toast } from 'sonner'
import { useQueries } from '@tanstack/react-query'
import {
  Copy,
  File as FileIcon,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  PencilLine,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { type DirectoryListing } from '@adamant/desktop-contract'
import { useCopyText } from '@/components/auth/use-copy-text'
import {
  ExplorerDialogs,
  explorerOperations,
  type ExplorerOperations,
} from '@/components/workspace/explorer-dialogs'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import { PANEL_NOTE_CLASS } from '@/components/workspace/workspace-empty'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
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
import { isMac } from '@/lib/keybindings/platform'
import { cn } from '@/lib/utils'
import { fileTreeRows, type DirectoryState, type FileTreeRow } from '@/lib/workspace/file-tree-rows'
import { useExplorerStore } from '@/stores/workspace-view/explorer-store'
import { parentDirectory, pathBaseName } from '@/stores/workspace-view/workspace-panes'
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
  const operations = useMemo(
    () => explorerOperations(workspaceKey, folderPath, actions),
    [workspaceKey, folderPath, actions],
  )
  return (
    <div data-testid="workspace-files-panel" className="flex min-h-0 flex-1 flex-col">
      <ExplorerDialogs operations={operations} />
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
            operations={operations}
            activePath={activePath}
          />
        )}
      </div>
    </div>
  )
}

/** The Files header: new file and folder at the top of the folder, and a refresh. */
export function FilesPanelActions(props: { readonly folderPath: string }): ReactNode {
  const refresh = useWorkspaceFilesRefresh()
  const ask = useExplorerStore((state) => state.ask)
  return (
    <>
      <TooltipWrapper label="New file" side="bottom" sideOffset={4} align="end">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="New file"
          data-testid="workspace-files-new-file"
          onClick={() => ask({ kind: 'new-file', folder: props.folderPath, directory: '' })}
        >
          <FilePlus className="size-4" />
        </Button>
      </TooltipWrapper>
      <TooltipWrapper label="New folder" side="bottom" sideOffset={4} align="end">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="New folder"
          onClick={() => ask({ kind: 'new-folder', folder: props.folderPath, directory: '' })}
        >
          <FolderPlus className="size-4" />
        </Button>
      </TooltipWrapper>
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
    </>
  )
}

// What a dragged tree row carries: its path, under a type no other drag uses.
const DRAG_TYPE = 'application/x-adamant-path'

/** Moves a dragged entry into `directory` ('' is the top), keeping its name. */
function dropInto(operations: ExplorerOperations, event: DragEvent, directory: string): void {
  const from = event.dataTransfer.getData(DRAG_TYPE)
  if (from === '') return
  event.preventDefault()
  event.stopPropagation()
  if ((parentDirectory(from) ?? '') === directory) return
  const to = directory === '' ? pathBaseName(from) : `${directory}/${pathBaseName(from)}`
  operations.move(from, to).catch((err: unknown) => {
    toast.error(err instanceof Error ? err.message : 'Could not move that.')
  })
}

function acceptsDrop(event: DragEvent): boolean {
  if (!event.dataTransfer.types.includes(DRAG_TYPE)) return false
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  return true
}

function FileTree(props: {
  readonly workspaceKey: string
  readonly folderPath: string
  readonly actions: WorkspaceActions
  readonly operations: ExplorerOperations
  readonly activePath: string | null
}): ReactNode {
  const [rootTarget, setRootTarget] = useState(false)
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
    <ul
      role="tree"
      aria-label="Files"
      className={cn(
        'flex min-h-full flex-col rounded-md pb-6',
        rootTarget && 'bg-foreground/5 ring-1 ring-ring/40 ring-inset',
      )}
      // A row dropped on the tree's empty space or a file goes to the top of the folder.
      onDragOver={(event) => setRootTarget(acceptsDrop(event))}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRootTarget(false)
      }}
      onDrop={(event) => {
        setRootTarget(false)
        dropInto(props.operations, event, '')
      }}
    >
      {rows.map((row) => (
        <TreeRowView
          key={rowKey(row)}
          row={row}
          folderPath={folderPath}
          actions={props.actions}
          operations={props.operations}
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
  readonly operations: ExplorerOperations
  readonly selected: boolean
  readonly onToggle: (directory: string) => void
}): ReactNode {
  const { row, selected } = props
  const rowRef = useRef<HTMLButtonElement>(null)
  const [dropTarget, setDropTarget] = useState(false)
  const ask = useExplorerStore((state) => state.ask)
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
          draggable
          data-testid="workspace-file-row"
          data-kind={entry.kind}
          data-path={entry.path}
          data-active={selected ? 'true' : 'false'}
          className={cn(
            ROW_CLASS,
            selected && 'bg-foreground/10',
            dropTarget && 'bg-foreground/10 ring-1 ring-ring/50 ring-inset',
          )}
          style={indent}
          onClick={() =>
            directory ? props.onToggle(entry.path) : props.actions.openFile(entry.path)
          }
          onKeyDown={(event: KeyboardEvent) => {
            const request = { folder: props.folderPath, path: entry.path, isDirectory: directory }
            if (event.key === 'F2' || (isMac() && event.key === 'Enter' && event.altKey)) {
              event.preventDefault()
              ask({ kind: 'rename', ...request })
            } else if (
              event.key === 'Delete' ||
              (event.key === 'Backspace' && (event.metaKey || event.ctrlKey))
            ) {
              event.preventDefault()
              ask({ kind: 'delete', ...request })
            }
          }}
          onDragStart={(event) => {
            event.dataTransfer.setData(DRAG_TYPE, entry.path)
            event.dataTransfer.effectAllowed = 'move'
          }}
          {...(directory
            ? {
                onDragOver: (event: DragEvent) => {
                  if (!acceptsDrop(event)) return
                  event.stopPropagation()
                  setDropTarget(true)
                },
                onDragLeave: () => setDropTarget(false),
                onDrop: (event: DragEvent) => {
                  setDropTarget(false)
                  dropInto(props.operations, event, entry.path)
                },
              }
            : {})}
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

/**
 * Right-click on a file or folder: make a file or folder beside or inside it, rename or move
 * it, put it in the Trash, copy its path, and show a file in the file manager.
 */
function EntryMenu(props: {
  readonly folderPath: string
  readonly path: string
  readonly isFile: boolean
  readonly children: ReactNode
}): ReactNode {
  const { copy } = useCopyText()
  const reveal = useWorkspaceFileReveal()
  const ask = useExplorerStore((state) => state.ask)
  const { folderPath, path, isFile } = props
  // New entries go inside a folder, or beside a file.
  const directory = isFile ? (parentDirectory(path) ?? '') : path
  const entry = { folder: folderPath, path, isDirectory: !isFile }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{props.children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-52" data-testid="workspace-file-menu">
        <ContextMenuItem onSelect={() => ask({ kind: 'new-file', folder: folderPath, directory })}>
          <FilePlus aria-hidden />
          New file…
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => ask({ kind: 'new-folder', folder: folderPath, directory })}
        >
          <FolderPlus aria-hidden />
          New folder…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => ask({ kind: 'rename', ...entry })}>
          <PencilLine aria-hidden />
          Rename or move…
          <span className="ml-auto text-ui-xs text-muted-foreground">F2</span>
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={() => ask({ kind: 'delete', ...entry })}>
          <Trash2 aria-hidden />
          Move to Trash…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => copy(absolutePath(folderPath, path))}>
          <Copy aria-hidden />
          Copy path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copy(path)}>
          <Copy aria-hidden />
          Copy relative path
        </ContextMenuItem>
        {isFile ? (
          <ContextMenuItem onSelect={() => reveal(folderPath, path)}>
            <FolderOpen aria-hidden />
            Reveal in file manager
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
