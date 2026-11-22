import { useMemo, useState, type ReactNode } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Check,
  GripVertical,
  ListOrdered,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Send,
  Square,
  Trash2,
} from 'lucide-react'
import { type ChangedFile, type DiffScope } from '@adamant/desktop-contract'
import {
  STATUS_CLASS,
  STATUS_LETTER,
  STATUS_WORD,
  totals,
} from '@/components/workspace/changes-panel'
import { findAgentModeOption } from '@/components/home/data/composer-options'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { Textarea } from '@/components/ui/textarea'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { TreeChevron } from '@/components/ui/tree-chevron'
import { useWorkspaceStatusQuery } from '@/hooks/api/use-workspace-files'
import { useWorkspaceWatch } from '@/hooks/api/use-workspace-watch'
import { useUndoWorkspaceChanges } from '@/hooks/api/use-workspace-git'
import { dirtyPathsIn, useEditorBuffers } from '@/stores/editor/editor-buffers'
import { cn } from '@/lib/utils'
import {
  queueOf,
  useMessageQueueStore,
  type PauseReason,
  type QueuedMessage,
} from '@/stores/composer/message-queue-store'
import { AttachmentList } from '@/components/home/composer/composer-attachments'
import { discardAttachments } from '@/hooks/use-composer-attachments'
import { PromptText } from '@/components/chat/prompt-text'

const PAUSED_LABEL: Readonly<Record<PauseReason, string>> = {
  manual: 'Paused',
  error: 'Paused after an error',
  stopped: 'Paused after a stop',
}

const STAT_CLASS = 'shrink-0 text-ui-xs font-medium tabular-nums'
const ROW_CLASS = 'flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-0.5 text-left'

interface ComposerStripProps {
  /** Whose queue this is: Home's chat or one workspace's. */
  readonly chatKey: string
  /** The checkout the agent works in, or null when there is none yet. */
  readonly folderPath: string | null
  /** Opens one changed file's diff; null where the chat has no pane to open it in. */
  readonly onOpenChange: ((scope: DiffScope, path: string) => void) | null
  /** The message the agent is working on, if any: it has been sent, so the queue leaves it out. */
  readonly runningId: string | null
  /** Sends one queued prompt now, moving it to the front if it was waiting. */
  readonly onSendNow: (id: string) => void
  /** What the agent is doing while it works, or null when it is idle. */
  readonly workingLabel: string | null
  /** Stops the turn that is running and holds the queue. */
  readonly onStop: () => void
  /** Carries on with a held queue: a failed or stopped prompt goes again, then the rest. */
  readonly onResume: () => void
}

interface ChangedEntry {
  readonly file: ChangedFile
  readonly scope: DiffScope
}

/**
 * What sits on top of a chat's prompt: the uncommitted changes in the agent's checkout, and the
 * prompts waiting for the agent's next turn. Draws nothing when there is neither.
 */
export function ComposerStrip(props: ComposerStripProps): ReactNode {
  const status = useWorkspaceStatusQuery(props.folderPath)
  // The strip's list must match the checkout when Undo all sends it: main refuses a list that
  // has gone stale. The home composer has no workspace view watching the folder for it, so the
  // agent's next turn left the list behind and the first Undo all failed. Watching here keeps it
  // in step wherever the strip is shown; main counts watches, so a workspace watching the same
  // folder is unaffected.
  useWorkspaceWatch(props.folderPath)
  const sent = useMessageQueueStore((state) => queueOf(state.queues, props.chatKey))
  const queue = useMemo(
    () => sent.filter((message) => message.id !== props.runningId),
    [sent, props.runningId],
  )
  const changes = useMemo((): ReadonlyArray<ChangedEntry> => {
    if (status.data === undefined) return []
    return [
      ...status.data.staged.map((file) => ({ file, scope: 'staged' as const })),
      ...status.data.changed.map((file) => ({ file, scope: 'unstaged' as const })),
      ...status.data.untracked.map((file) => ({ file, scope: 'unstaged' as const })),
    ]
  }, [status.data])
  if (changes.length === 0 && queue.length === 0 && props.workingLabel === null) return null
  return (
    <div data-composer-strip="" data-testid="composer-strip" className="flex flex-col gap-2">
      {props.workingLabel !== null ? (
        <div
          role="status"
          data-testid="composer-strip-working"
          className={cn(
            ROW_CLASS,
            'justify-between rounded-lg bg-foreground/3 px-2 py-1.5 ring-1 ring-border ring-inset',
          )}
        >
          <span className="flex min-w-0 items-center gap-2 text-ui-sm">
            <MutedAgentSpinner />
            <span className="truncate">{props.workingLabel}…</span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="composer-strip-stop"
            onClick={props.onStop}
          >
            <Square data-icon="inline-start" />
            Stop
          </Button>
        </div>
      ) : null}
      {changes.length > 0 && props.folderPath !== null ? (
        <ChangedFilesSection
          key={props.folderPath}
          folderPath={props.folderPath}
          changes={changes}
          onOpenChange={props.onOpenChange}
          working={props.workingLabel !== null || props.runningId !== null}
          truncated={status.data?.truncated ?? false}
        />
      ) : null}
      {queue.length > 0 ? (
        <MessageQueueSection
          chatKey={props.chatKey}
          folderPath={props.folderPath}
          queue={queue}
          onSendNow={props.onSendNow}
          onResume={props.onResume}
        />
      ) : null}
    </div>
  )
}

function ChangedFilesSection(props: {
  readonly folderPath: string
  readonly working: boolean
  readonly truncated: boolean
  readonly changes: ReadonlyArray<ChangedEntry>
  readonly onOpenChange: ((scope: DiffScope, path: string) => void) | null
}): ReactNode {
  const { changes, onOpenChange } = props
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const undo = useUndoWorkspaceChanges(props.folderPath)
  const dirty = useEditorBuffers((state) => dirtyPathsIn(state.buffers, props.folderPath).size > 0)
  const blockedReason = props.working
    ? 'Stop the agent before undoing changes.'
    : dirty
      ? 'Save or discard unsaved editor changes before undoing.'
      : props.truncated
        ? 'The changed file list is incomplete. Use Git to review these changes.'
        : null
  const paths = [
    ...new Set(
      changes.flatMap(({ file }) =>
        file.previousPath === null ? [file.path] : [file.path, file.previousPath],
      ),
    ),
  ]
  const count = new Set(changes.map((entry) => entry.file.path)).size
  const { added, removed } = totals(changes.map((entry) => entry.file))
  return (
    <Collapsible
      variant="panel"
      open={open}
      onOpenChange={setOpen}
      className="rounded-lg bg-foreground/3 ring-1 ring-border ring-inset"
    >
      <div className="flex items-center gap-2 pr-2">
        <CollapsibleTrigger
          variant="panel"
          data-testid="composer-strip-changes-toggle"
          className="flex min-w-0 flex-1 items-center text-ui-sm hover:bg-transparent"
        >
          <TreeChevron expanded={open} onToggle={undefined} />
          <span className="truncate">
            {count} {count === 1 ? 'file' : 'files'} changed
          </span>
          <span className={cn(STAT_CLASS, 'text-success')}>+{added}</span>
          <span className={cn(STAT_CLASS, 'text-destructive')}>−{removed}</span>
        </CollapsibleTrigger>
        <TooltipWrapper
          label={blockedReason ?? 'Undo all listed changes, saving a Git stash backup first.'}
          side="top"
          sideOffset={4}
          align="end"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="composer-strip-undo-all"
            disabled={undo.isPending || blockedReason !== null}
            onClick={() => setConfirming(true)}
            className="text-muted-foreground"
          >
            <RotateCcw data-icon="inline-start" />
            {undo.isPending ? 'Undoing…' : 'Undo all'}
          </Button>
        </TooltipWrapper>
      </div>
      <CollapsibleContent>
        <ul className="flex max-h-48 flex-col overflow-y-auto px-1 pb-1">
          {changes.map(({ file, scope }) => {
            const body = (
              <>
                <span
                  aria-hidden
                  className={cn(
                    'w-3 shrink-0 text-center font-mono text-ui-xs font-semibold',
                    STATUS_CLASS[file.status],
                  )}
                >
                  {STATUS_LETTER[file.status]}
                </span>
                <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs">
                  {file.previousPath === null ? file.path : `${file.previousPath} → ${file.path}`}
                </StartTruncatedText>
                {file.additions === null ? null : (
                  <span className={cn(STAT_CLASS, 'text-success')}>+{file.additions}</span>
                )}
                {file.deletions === null ? null : (
                  <span className={cn(STAT_CLASS, 'text-destructive')}>−{file.deletions}</span>
                )}
              </>
            )
            const label = `${file.path}, ${STATUS_WORD[file.status]}`
            return (
              <li key={`${scope}:${file.status}:${file.path}`}>
                {onOpenChange === null ? (
                  <div aria-label={label} className={cn(ROW_CLASS, 'text-ui-sm')}>
                    {body}
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={label}
                    onClick={() => onOpenChange(scope, file.path)}
                    className={cn(
                      ROW_CLASS,
                      'text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring',
                    )}
                  >
                    {body}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      </CollapsibleContent>
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Undo all changes?"
        description={`Restore all ${count} changed ${count === 1 ? 'file' : 'files'} to the last commit, including staged changes and new files. This includes your own edits. A backup will be saved in Git stash so you can recover them.`}
        cascadeSummary={null}
        actionLabel="Undo all"
        isPending={undo.isPending}
        blockedReason={blockedReason}
        onConfirm={() => {
          if (undo.isPending || blockedReason !== null) return
          undo.mutate(paths, { onSuccess: () => setConfirming(false) })
        }}
      />
    </Collapsible>
  )
}

function MessageQueueSection(props: {
  readonly chatKey: string
  readonly folderPath: string | null
  readonly queue: ReadonlyArray<QueuedMessage>
  readonly onSendNow: (id: string) => void
  readonly onResume: () => void
}): ReactNode {
  const { chatKey, queue } = props
  const paused = useMessageQueueStore((state) => state.paused[chatKey] ?? false)
  const reason = useMessageQueueStore((state) => state.pauseReasons[chatKey] ?? null)
  const setPaused = useMessageQueueStore((state) => state.setPaused)
  const move = useMessageQueueStore((state) => state.move)
  const [open, setOpen] = useState(true)
  const sensors = useSensors(
    // A press that does not travel is a click on the row's buttons, not a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const onDragEnd = (event: DragEndEvent): void => {
    if (event.over === null) return
    move(chatKey, String(event.active.id), String(event.over.id))
  }
  return (
    <Collapsible
      variant="panel"
      open={open}
      onOpenChange={setOpen}
      data-testid="composer-strip-queue"
      data-paused={paused || undefined}
      className="rounded-lg bg-foreground/3 ring-1 ring-border ring-inset"
    >
      <div className="flex items-center gap-2 pr-2">
        <CollapsibleTrigger
          variant="panel"
          className="flex min-w-0 flex-1 items-center text-ui-sm hover:bg-transparent"
        >
          <TreeChevron expanded={open} onToggle={undefined} />
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              paused ? 'bg-muted-foreground' : 'bg-success',
            )}
          />
          <span className="truncate">Message queue</span>
          <span className="flex shrink-0 items-center gap-1 text-ui-xs text-muted-foreground">
            <ListOrdered aria-hidden className="size-3.5" />
            {queue.length} {queue.length === 1 ? 'message' : 'messages'}
          </span>
        </CollapsibleTrigger>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-pressed={paused}
          data-testid="composer-strip-queue-pause"
          onClick={() => (paused ? props.onResume() : setPaused(chatKey, true, 'manual'))}
        >
          {paused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}
          {paused ? 'Resume' : 'Pause'}
        </Button>
      </div>
      <CollapsibleContent>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
          onDragEnd={onDragEnd}
        >
          <SortableContext
            items={queue.map((message) => message.id)}
            strategy={verticalListSortingStrategy}
          >
            <ol className="flex max-h-56 flex-col overflow-y-auto px-1 pb-1">
              {queue.map((message, index) => (
                <QueuedMessageRow
                  key={message.id}
                  chatKey={chatKey}
                  folderPath={props.folderPath}
                  message={message}
                  position={index + 1}
                  paused={paused}
                  pausedWhy={reason}
                  onSendNow={props.onSendNow}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      </CollapsibleContent>
    </Collapsible>
  )
}

function QueuedMessageRow(props: {
  readonly chatKey: string
  readonly folderPath: string | null
  readonly message: QueuedMessage
  readonly position: number
  readonly paused: boolean
  readonly pausedWhy: PauseReason | null
  readonly onSendNow: (id: string) => void
}): ReactNode {
  const { chatKey, message } = props
  const update = useMessageQueueStore((state) => state.update)
  const remove = useMessageQueueStore((state) => state.remove)
  const [editing, setEditing] = useState<string | null>(null)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: message.id,
    disabled: editing !== null,
  })
  const save = (): void => {
    if (editing === null || editing.trim().length === 0) return
    update(chatKey, message.id, editing)
    setEditing(null)
  }
  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      data-testid="composer-strip-queued-message"
      className={cn(
        'flex items-start gap-1.5 rounded-md py-1 pr-1 pl-0.5',
        isDragging && 'relative z-10 bg-background shadow-sm ring-1 ring-border',
      )}
    >
      <button
        type="button"
        aria-label={`Move message ${props.position}`}
        disabled={editing !== null}
        className="mt-0.5 flex size-6 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-3.5" />
      </button>
      {editing === null ? (
        <div className="flex min-w-0 flex-1 flex-col gap-1 py-0.5">
          <p className="text-ui-sm break-words whitespace-pre-wrap">
            <PromptText text={message.text} folderPath={props.folderPath} />
          </p>
          <AttachmentList attachments={message.attachments} />
        </div>
      ) : (
        <Textarea
          autoFocus
          size="sm"
          aria-label={`Edit message ${props.position}`}
          value={editing}
          className="min-h-8 flex-1"
          onChange={(event) => setEditing(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setEditing(null)
            } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              save()
            }
          }}
        />
      )}
      <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-foreground/3 py-0.5 pr-0.5 pl-1 ring-1 ring-border ring-inset">
        <QueuedModeBadge message={message} />
        <span className="pr-1 text-ui-xs whitespace-nowrap text-muted-foreground">
          {props.paused ? PAUSED_LABEL[props.pausedWhy ?? 'manual'] : 'Queued for next turn'}
        </span>
        {editing === null ? (
          <IconAction label="Edit message" onClick={() => setEditing(message.text)}>
            <Pencil className="size-3.5" />
          </IconAction>
        ) : (
          <IconAction label="Save message" onClick={save}>
            <Check className="size-3.5" />
          </IconAction>
        )}
        <IconAction
          label="Delete message"
          onClick={() => {
            remove(chatKey, message.id)
            discardAttachments(message.attachments)
          }}
        >
          <Trash2 className="size-3.5" />
        </IconAction>
        {editing === null ? (
          <IconAction label="Send now" onClick={() => props.onSendNow(message.id)}>
            <Send className="size-3.5" />
          </IconAction>
        ) : null}
      </div>
    </li>
  )
}

/** The mode a prompt was sent in, which is how it will run whatever the composer says now. */
function QueuedModeBadge(props: { readonly message: QueuedMessage }): ReactNode {
  const option = findAgentModeOption(props.message.mode)
  const Icon = option.icon
  const hint =
    props.message.mode === 'multi-task'
      ? 'Adamant will propose a split into parallel tasks for you to confirm before any runs.'
      : option.description
  return (
    <TooltipWrapper label={hint} side="top" sideOffset={4} align="center">
      <span
        data-testid="composer-strip-queued-mode"
        data-mode={props.message.mode}
        className="flex items-center gap-1 rounded-sm bg-foreground/5 px-1.5 py-0.5 text-ui-xs whitespace-nowrap text-muted-foreground"
      >
        <Icon aria-hidden className="size-3" />
        {option.label}
      </span>
    </TooltipWrapper>
  )
}

function IconAction(props: {
  readonly label: string
  readonly onClick: () => void
  readonly children: ReactNode
}): ReactNode {
  return (
    <TooltipWrapper label={props.label} side="top" sideOffset={4} align="center">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={props.label}
        onClick={props.onClick}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  )
}
