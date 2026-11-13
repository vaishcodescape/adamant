import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCw,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { TERMINAL_LIMIT, type TerminalInfo } from '@adamant/desktop-contract'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import {
  terminalsAvailable,
  useTerminalCreate,
  useTerminalKill,
  useTerminalRename,
  useTerminalRestart,
  useTerminals,
} from '@/hooks/api/use-terminals'
import { terminalTitle } from '@/lib/terminal/terminal-title'
import { cn } from '@/lib/utils'

export interface TerminalsPanelProps {
  /** Where a new terminal starts: a folder, one of its worktrees, or null for the home folder. */
  readonly cwd: string | null
  /** The terminal whose pane is in front, or null. */
  readonly activeTerminalId: string | null
  /** Called to show a terminal: for a row that was clicked, and for one just started. */
  readonly onOpen: (terminalId: string) => void
}

const EMPTY_CLASS = 'px-2 py-6 text-center text-ui-sm text-muted-foreground'
const reportError = (error: Error): void => {
  toast.error(error.message)
}

/**
 * The Terminals panel of a sidebar: a header with "New terminal", and the window's terminals
 * below it. Hosts with a header of their own can mount `TerminalsList` and `NewTerminalButton`
 * instead.
 */
export function TerminalsPanel(props: TerminalsPanelProps): ReactNode {
  return (
    <section
      aria-label="Terminals"
      data-testid="terminals-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <TerminalIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/80" />
          <p className="truncate text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
            Terminals
          </p>
        </div>
        <NewTerminalButton cwd={props.cwd} onOpen={props.onOpen} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <TerminalsList {...props} />
      </div>
    </section>
  )
}

/** The "+" that starts a shell in `cwd` and hands the new terminal to `onOpen`. */
export function NewTerminalButton(props: Pick<TerminalsPanelProps, 'cwd' | 'onOpen'>): ReactNode {
  const { cwd, onOpen } = props
  const terminals = useTerminals()
  const create = useTerminalCreate()
  const available = terminalsAvailable()
  const running = terminals.data?.filter((terminal) => terminal.status === 'running').length ?? 0
  const full = running >= TERMINAL_LIMIT
  const label = !available
    ? 'Terminals are available in the desktop app'
    : full
      ? `${TERMINAL_LIMIT} terminals are open. Close one to start another`
      : 'New terminal'
  return (
    <TooltipWrapper label={label} side="bottom" sideOffset={undefined} align="end">
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label="New terminal"
        data-testid="terminals-panel-new"
        // `aria-disabled`, not `disabled`: a disabled button would not show why it is.
        aria-disabled={!available || full || create.isPending}
        onClick={() => {
          if (!available || full || create.isPending) return
          create.mutate(
            { cwd },
            { onSuccess: (terminal) => onOpen(terminal.id), onError: reportError },
          )
        }}
      >
        {create.isPending ? <MutedAgentSpinner /> : <Plus className="size-4" />}
      </Button>
    </TooltipWrapper>
  )
}

/** The window's terminals, oldest first, with their loading, failed and empty states. */
export function TerminalsList(props: TerminalsPanelProps): ReactNode {
  const terminals = useTerminals()

  if (!terminalsAvailable()) {
    return <p className={EMPTY_CLASS}>Terminals are available in the desktop app.</p>
  }
  if (terminals.isPending) return <TerminalsSkeleton />
  if (terminals.isError) {
    return (
      <div
        data-testid="terminals-panel-error"
        className="flex flex-col gap-2 px-2 py-1.5 text-ui-sm text-destructive"
      >
        <span className="min-w-0">{terminals.error.message}</span>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={terminals.isRefetching}
            onClick={() => void terminals.refetch()}
          >
            Retry
          </Button>
        </div>
      </div>
    )
  }
  if (terminals.data.length === 0) {
    return (
      <p data-testid="terminals-panel-empty" className={EMPTY_CLASS}>
        No terminals yet.
      </p>
    )
  }
  return (
    <ul aria-label="Terminals" data-testid="terminals-panel-list" className="space-y-0.5">
      {terminals.data.map((terminal) => (
        <TerminalRow
          key={terminal.id}
          terminal={terminal}
          active={terminal.id === props.activeTerminalId}
          onOpen={props.onOpen}
        />
      ))}
    </ul>
  )
}

function TerminalsSkeleton(): ReactNode {
  return (
    <div aria-hidden data-testid="terminals-panel-skeleton" className="space-y-0.5">
      {['w-2/3', 'w-1/2', 'w-3/5'].map((width) => (
        <div key={width} className="flex h-7 items-center gap-1.5 rounded-md px-2">
          <Skeleton className="size-3.5 shrink-0 rounded-sm" />
          <Skeleton className={cn('h-3 rounded', width)} />
        </div>
      ))}
    </div>
  )
}

interface RowAction {
  readonly id: string
  readonly label: string
  readonly icon: ReactNode
  readonly destructive: boolean
  readonly onSelect: () => void
}

function TerminalRow(props: {
  readonly terminal: TerminalInfo
  readonly active: boolean
  readonly onOpen: (terminalId: string) => void
}): ReactNode {
  const { terminal, active, onOpen } = props
  const exited = terminal.status === 'exited'
  const label = terminalTitle(terminal)
  const rename = useTerminalRename()
  const kill = useTerminalKill()
  const restart = useTerminalRestart()
  const [renaming, setRenaming] = useState(false)

  const commitRename = (value: string): void => {
    setRenaming(false)
    const typed = value.trim()
    // Blank, or the automatic name typed back, means "name it after its folder again".
    const automatic = terminalTitle({ ...terminal, title: null })
    const title = typed.length === 0 || typed === automatic ? null : typed
    if (title === terminal.title) return
    rename.mutate({ terminalId: terminal.id, title }, { onError: reportError })
  }

  const actions: RowAction[] = [
    {
      id: 'rename',
      label: 'Rename',
      icon: <Pencil className="size-3.5" />,
      destructive: false,
      onSelect: () => setRenaming(true),
    },
    ...(exited
      ? [
          {
            id: 'restart',
            label: 'Restart',
            icon: <RotateCw className="size-3.5" />,
            destructive: false,
            onSelect: () => restart.mutate(terminal.id, { onError: reportError }),
          },
        ]
      : []),
    {
      id: 'kill',
      // A running shell is ended; an exited one only has its last output left to drop.
      label: exited ? 'Remove' : 'Kill',
      icon: <Trash2 className="size-3.5" />,
      destructive: true,
      onSelect: () => kill.mutate(terminal.id, { onError: reportError }),
    },
  ]

  return (
    <li>
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={renaming}>
          <div className="group/term-row relative">
            {renaming ? (
              <div className="flex h-7 w-full items-center gap-1.5 rounded-md bg-foreground/8 pr-1 pl-2 text-ui-sm">
                <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                <RenameField
                  terminalId={terminal.id}
                  initial={label}
                  onCommit={commitRename}
                  onCancel={() => setRenaming(false)}
                />
              </div>
            ) : (
              <>
                <button
                  type="button"
                  data-testid={`terminals-panel-row-${terminal.id}`}
                  data-terminal-status={terminal.status}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex h-7 w-full items-center gap-1.5 rounded-md pr-8 pl-2 text-left text-ui-sm transition-colors',
                    'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    active
                      ? 'bg-foreground/8 font-medium text-foreground'
                      : 'text-foreground/75 hover:bg-foreground/5 hover:text-foreground',
                  )}
                  onClick={() => onOpen(terminal.id)}
                  onDoubleClick={() => setRenaming(true)}
                >
                  <TerminalIcon
                    className={cn(
                      'size-3.5 shrink-0',
                      exited ? 'text-muted-foreground/40' : 'text-muted-foreground/70',
                    )}
                  />
                  <span
                    className={cn('min-w-0 flex-1 truncate', exited && 'text-muted-foreground')}
                  >
                    {label}
                  </span>
                  {exited ? (
                    <span className="shrink-0 text-ui-xs font-normal text-muted-foreground">
                      Exited
                    </span>
                  ) : null}
                </button>
                <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/term-row:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Terminal actions for ${label}`}
                        data-testid={`terminals-panel-more-${terminal.id}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <MoreHorizontal className="size-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-max">
                      {actions.map((action) => (
                        <RowMenuEntry key={action.id} action={action} menu="dropdown" />
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </>
            )}
          </div>
        </ContextMenuTrigger>
        {renaming ? null : (
          <ContextMenuContent>
            {actions.map((action) => (
              <RowMenuEntry key={action.id} action={action} menu="context" />
            ))}
          </ContextMenuContent>
        )}
      </ContextMenu>
    </li>
  )
}

/** One row action, drawn the same in the "…" menu and the right-click menu. */
function RowMenuEntry(props: {
  readonly action: RowAction
  readonly menu: 'dropdown' | 'context'
}): ReactNode {
  const { action, menu } = props
  const Item = menu === 'dropdown' ? DropdownMenuItem : ContextMenuItem
  const Separator = menu === 'dropdown' ? DropdownMenuSeparator : ContextMenuSeparator
  return (
    <>
      {action.destructive ? <Separator /> : null}
      <Item
        variant={action.destructive ? 'destructive' : 'default'}
        data-testid={`terminals-panel-${menu}-${action.id}`}
        onSelect={action.onSelect}
      >
        {action.icon}
        {action.label}
      </Item>
    </>
  )
}

/** The inline name editor: Enter or leaving the field saves, Escape puts the old name back. */
function RenameField(props: {
  readonly terminalId: string
  readonly initial: string
  readonly onCommit: (value: string) => void
  readonly onCancel: () => void
}): ReactNode {
  const [value, setValue] = useState(props.initial)
  const inputRef = useRef<HTMLInputElement>(null)
  // Enter removes the field, and a removed field can still report a blur: one answer only.
  const settled = useRef(false)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const settle = (commit: boolean): void => {
    if (settled.current) return
    settled.current = true
    if (commit) props.onCommit(value)
    else props.onCancel()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      settle(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      settle(false)
    }
  }

  return (
    <Input
      ref={inputRef}
      aria-label="Terminal name"
      data-testid={`terminals-panel-rename-${props.terminalId}`}
      value={value}
      maxLength={80}
      size="xs"
      className="h-6 min-w-0 flex-1 px-1 text-ui-sm"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => settle(true)}
      onKeyDown={handleKeyDown}
    />
  )
}
