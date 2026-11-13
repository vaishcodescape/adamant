import { useEffect, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  Copy,
  FolderOpen,
  GitCompare,
  GitMerge,
  MessageSquarePlus,
  RefreshCw,
  Save,
  Sparkles,
} from 'lucide-react'
import { WORKSPACE_FILE_MAX_BYTES } from '@adamant/desktop-contract'
import { useCopyText } from '@/components/auth/use-copy-text'
import { CodeEditor } from '@/components/editor/code-editor'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useWorkspaceFileQuery, useWorkspaceFileReveal } from '@/hooks/api/use-workspace-files'
import {
  askAboutBuffer,
  bufferLineBreak,
  compareWithDisk,
  endReview,
  mergeDiskChange,
  openBuffer,
  proposeIntoBuffer,
  saveBuffer,
  takeDiskChange,
  takeDiskVersion,
} from '@/lib/editor/editor-session'
import { languageLabelFor } from '@/lib/editor/languages'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { cn } from '@/lib/utils'
import {
  bufferKey,
  useEditorBuffers,
  type BufferKey,
  type BufferMeta,
} from '@/stores/editor/editor-buffers'
import { pathBaseName, pathCrumbs } from '@/stores/workspace-view/workspace-panes'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const LIMIT_LABEL = formatSize(WORKSPACE_FILE_MAX_BYTES)

/** The open file's path as buttons. Each directory shows that folder in the tree. */
function FileCrumbs(props: {
  readonly folderPath: string
  readonly path: string
  readonly onReveal: (directory: string | null) => void
}): ReactNode {
  const crumbs = pathCrumbs(props.path)
  return (
    <nav
      aria-label="File path"
      className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden font-mono text-code-xs"
    >
      <Crumb label={pathBaseName(props.folderPath)} onClick={() => props.onReveal(null)} />
      {crumbs.directories.map((crumb) => (
        <span key={crumb.path} className="flex min-w-0 items-center gap-0.5">
          <Slash />
          <Crumb label={crumb.name} onClick={() => props.onReveal(crumb.path)} />
        </span>
      ))}
      <Slash />
      <span aria-current="page" className="max-w-[45%] shrink-0 truncate">
        {crumbs.name}
      </span>
    </nav>
  )
}

function Slash(): ReactNode {
  return (
    <span aria-hidden className="shrink-0 text-muted-foreground/50">
      /
    </span>
  )
}

function Crumb(props: { readonly label: string; readonly onClick: () => void }): ReactNode {
  return (
    <button
      type="button"
      data-testid="workspace-file-crumb"
      onClick={props.onClick}
      className="min-w-0 shrink truncate rounded-sm text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
    >
      {props.label}
    </button>
  )
}

function PaneNote(props: { readonly title: string; readonly note: string }): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
      <p className="text-ui-sm font-medium">{props.title}</p>
      <p className="text-ui-xs text-pretty text-muted-foreground">{props.note}</p>
    </div>
  )
}

function IconAction(props: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick: () => void
  readonly children: ReactNode
}): ReactNode {
  return (
    <TooltipWrapper label={props.label} side="bottom" sideOffset={4} align="end">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={props.label}
        disabled={props.disabled}
        onClick={props.onClick}
      >
        {props.children}
      </Button>
    </TooltipWrapper>
  )
}

/** Where the buffer stands against the disk, in a word. Live: it changes as a save lands. */
function SaveState(props: { readonly meta: BufferMeta | undefined }): ReactNode {
  const { meta } = props
  if (meta === undefined) return null
  let label: string
  let tone = 'text-muted-foreground'
  if (meta.readOnly) label = 'Read-only'
  else if (meta.saving) label = 'Saving…'
  else if (meta.diskChange !== null) {
    label = 'Changed on disk'
    tone = 'text-warning'
  } else if (meta.dirty) {
    label = 'Unsaved'
    tone = 'text-foreground'
  } else label = 'Saved'
  return (
    <span
      data-testid="workspace-file-save-state"
      aria-live="polite"
      className={cn('shrink-0 text-ui-xs tabular-nums', tone)}
    >
      {label}
    </span>
  )
}

/**
 * The file changed on disk while the buffer held unsaved edits. Nothing has been replaced; the
 * person picks how the two come together.
 */
function DiskChangeBar(props: {
  readonly bufferKey: BufferKey
  readonly meta: BufferMeta
}): ReactNode {
  const { bufferKey: key, meta } = props
  const change = meta.diskChange
  if (change === null) return null
  const gone = change.revision === null
  const comparing = meta.review?.kind === 'disk'
  return (
    <div
      role="alert"
      data-testid="workspace-file-disk-change"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-warning/30 bg-warning/8 px-3 py-1.5"
    >
      <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-warning" />
      <p className="min-w-0 flex-1 text-ui-xs text-pretty">
        {gone
          ? 'This file was deleted on disk. Your text is still here.'
          : change.text === null
            ? 'This file changed on disk. Reading the new version…'
            : comparing
              ? 'Comparing with the disk version. Reject a change to take the disk’s lines, then save to keep the result.'
              : 'This file changed on disk while you had unsaved edits. Nothing was overwritten.'}
      </p>
      <div className="flex shrink-0 items-center gap-1">
        {gone ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void saveBuffer(key, null)}
          >
            <Save data-icon="inline-start" />
            Save to restore
          </Button>
        ) : change.text === null ? null : (
          <>
            {comparing ? null : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="workspace-file-merge"
                  onClick={() => {
                    const result = mergeDiskChange(key)
                    if (result !== null && !result.clean) {
                      toast.warning('These edits overlap', {
                        description: `${String(result.conflicts)} ${result.conflicts === 1 ? 'place was' : 'places were'} changed both here and on disk. Compare them to choose line by line.`,
                      })
                    }
                  }}
                >
                  <GitMerge data-icon="inline-start" />
                  Merge
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => compareWithDisk(key)}
                >
                  <GitCompare data-icon="inline-start" />
                  Compare
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="workspace-file-keep-mine"
              onClick={() => {
                void saveBuffer(key, change.revision).then((saved) => {
                  if (saved) endReview(key)
                })
              }}
            >
              {comparing ? 'Save this version' : 'Keep mine'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              onClick={() => takeDiskChange(key)}
            >
              Use disk version
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

/** An agent proposal under inline review: each chunk can be kept or rejected in place. */
function AgentReviewBar(props: {
  readonly bufferKey: BufferKey
  readonly meta: BufferMeta
}): ReactNode {
  const { bufferKey: key, meta } = props
  if (meta.review?.kind !== 'agent') return null
  const original = meta.review.original
  return (
    <div
      data-testid="workspace-file-agent-review"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-info/25 bg-info/7 px-3 py-1.5"
    >
      <Sparkles aria-hidden className="size-3.5 shrink-0 text-info" />
      <p className="min-w-0 flex-1 text-ui-xs text-pretty">
        Adamant’s proposal is in this file, not saved. Keep or reject each change inline, edit
        freely, then save.
      </p>
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" variant="outline" size="xs" onClick={() => endReview(key)}>
          <Check data-icon="inline-start" />
          Done reviewing
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="text-muted-foreground"
          onClick={() => {
            proposeIntoBuffer(key, original)
            endReview(key)
          }}
        >
          Reject all
        </Button>
      </div>
    </div>
  )
}

/**
 * One file of the folder in the editor. Text up to 512 KB opens for editing; a larger file or a
 * binary one says so, and can still be shown in the file manager. Saves are checked against the
 * disk (see `lib/editor/editor-session.ts`), and the file is watched while it is open, so a
 * change made by an agent or another tool is taken in, or held for the person when they have
 * unsaved edits.
 */
export function WorkspaceFilePane(props: {
  readonly folderPath: string
  readonly path: string
  /** A crumb was chosen: show that directory in the file tree. Null is the folder root. */
  readonly onReveal: (directory: string | null) => void
}): ReactNode {
  const { folderPath, path } = props
  const key = bufferKey(folderPath, path)
  const file = useWorkspaceFileQuery(folderPath, path, true)
  const reveal = useWorkspaceFileReveal()
  const { copied, copy } = useCopyText()
  const content = file.data
  const meta = useEditorBuffers((state) => state.buffers[key])

  // Every read is news for the buffer: the first opens it, later ones are checked against it.
  useEffect(() => {
    if (content?.state === 'text') openBuffer(folderPath, path, content)
    else if (content?.state === 'missing') takeDiskVersion(key, null, null)
  }, [content, folderPath, path, key])

  const absolute =
    content !== undefined && content.state !== 'missing' ? content.absolutePath : null
  const editing = meta !== undefined && (content?.state === 'text' || content?.state === 'missing')

  return (
    <div data-testid="workspace-file-pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 px-3">
        <FileCrumbs folderPath={folderPath} path={path} onReveal={props.onReveal} />
        <SaveState meta={meta} />
        {editing ? (
          <>
            <IconAction
              label={`Ask Adamant about the selection (${SHORTCUT.ask})`}
              onClick={() => {
                if (!askAboutBuffer(key)) toast('Select some code first, then ask about it.')
              }}
            >
              <MessageSquarePlus className="size-4" />
            </IconAction>
            <IconAction
              label={`Save (${SHORTCUT.save})`}
              disabled={meta.readOnly || meta.saving || !meta.dirty}
              onClick={() => void saveBuffer(key)}
            >
              <Save className="size-4" />
            </IconAction>
          </>
        ) : null}
        <IconAction
          label={copied ? 'Copied' : 'Copy path'}
          disabled={absolute === null}
          onClick={() => {
            if (absolute !== null) copy(absolute)
          }}
        >
          <Copy className="size-4" />
        </IconAction>
        <IconAction
          label="Reveal in file manager"
          disabled={absolute === null}
          onClick={() => reveal(folderPath, path)}
        >
          <FolderOpen className="size-4" />
        </IconAction>
        <IconAction
          label="Check the disk again"
          disabled={file.isFetching}
          onClick={() => void file.refetch()}
        >
          <RefreshCw className="size-4" />
        </IconAction>
      </div>
      {file.isError && !editing ? (
        <PaneNote title="This file could not be read" note={file.error.message} />
      ) : content === undefined ? (
        <PaneNote title="Reading…" note={path} />
      ) : content.state === 'missing' && meta === undefined ? (
        <PaneNote
          title="Not on disk"
          note="Git still lists this file, but it has been deleted and the deletion is not committed."
        />
      ) : content.state === 'too-large' ? (
        <PaneNote
          title="Too large to edit here"
          note={`This file is ${formatSize(content.size)}. Files up to ${LIMIT_LABEL} open in the editor.`}
        />
      ) : content.state === 'binary' ? (
        <PaneNote title="Binary file" note="This file is not text, so it is not shown here." />
      ) : meta === undefined ? (
        <PaneNote title="Opening…" note={path} />
      ) : (
        <>
          <DiskChangeBar bufferKey={key} meta={meta} />
          <AgentReviewBar bufferKey={key} meta={meta} />
          {meta.readOnly ? (
            <p className="shrink-0 border-b border-border/60 px-3 py-1 text-ui-xs text-muted-foreground">
              This file is not UTF-8 text, so it opens read-only: saving would change bytes you did
              not edit.
            </p>
          ) : null}
          <CodeEditor bufferKey={key} autoFocus label={`Editor for ${path}`} />
          <EditorStatusLine path={path} bufferKey={key} />
        </>
      )}
    </div>
  )
}

const SHORTCUT = {
  save: formatChordForDisplay('mod+s'),
  find: formatChordForDisplay('mod+f'),
  ask: formatChordForDisplay('mod+l'),
}

function EditorStatusLine(props: {
  readonly path: string
  readonly bufferKey: BufferKey
}): ReactNode {
  const lineBreak = bufferLineBreak(props.bufferKey)
  return (
    <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border/60 px-3 text-micro text-muted-foreground">
      <span>{languageLabelFor(props.path)}</span>
      <span>{lineBreak === '\r\n' ? 'CRLF' : 'LF'}</span>
      <span>UTF-8</span>
      <span className="ml-auto hidden truncate sm:inline">
        {SHORTCUT.save} save · {SHORTCUT.find} find · {SHORTCUT.ask} ask Adamant
      </span>
    </div>
  )
}
