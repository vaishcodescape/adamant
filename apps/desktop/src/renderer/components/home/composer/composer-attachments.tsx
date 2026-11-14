import { type ReactNode } from 'react'
import { FileText, Paperclip, X } from 'lucide-react'
import { type AgentAttachment } from '@adamant/desktop-contract'
import { ToolbarPillButton } from '@/components/home/toolbar/toolbar-buttons'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { attachmentSizeLabel } from '@/lib/composer/attachments'
import { cn } from '@/lib/utils'

/**
 * One attached file: a thumbnail for an image, a glyph for anything else, then its name. With
 * `onRemove` (the composer) it has a remove button; in the queue and the transcript it is a label.
 */
export function AttachmentChip(props: {
  readonly attachment: AgentAttachment
  readonly onRemove?: (() => void) | undefined
  readonly className?: string | undefined
}): ReactNode {
  const { attachment } = props
  return (
    <TooltipWrapper
      label={`${attachment.name} · ${attachmentSizeLabel(attachment.size)}`}
      side="top"
      sideOffset={6}
      align="start"
    >
      <span
        data-testid="composer-attachment"
        data-kind={attachment.kind}
        className={cn(
          'inline-flex h-7 max-w-52 min-w-0 items-center gap-1.5 rounded-md bg-foreground/5 py-0.5 pr-1.5 pl-0.5 text-ui-xs text-foreground ring-1 ring-border ring-inset',
          props.className,
        )}
      >
        {attachment.preview === null ? (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-foreground/5 text-muted-foreground">
            <FileText className="size-3.5" aria-hidden />
          </span>
        ) : (
          <img
            src={attachment.preview}
            alt=""
            draggable={false}
            className="size-6 shrink-0 rounded-sm object-cover"
          />
        )}
        <span className="truncate">{attachment.name}</span>
        {props.onRemove === undefined ? null : (
          <button
            type="button"
            aria-label={`Remove ${attachment.name}`}
            data-testid="composer-attachment-remove"
            className="-mr-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            // Down, not click: the composer keeps focus.
            onMouseDown={(event) => {
              event.preventDefault()
              props.onRemove?.()
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              props.onRemove?.()
            }}
          >
            <X className="size-3" aria-hidden />
          </button>
        )}
      </span>
    </TooltipWrapper>
  )
}

/** The files on the draft, in a row over the text. Nothing attached: nothing drawn. */
export function ComposerAttachmentTray(props: {
  readonly attachments: ReadonlyArray<AgentAttachment>
  /** Files still being read in, shown as a waiting chip so a large paste is not silent. */
  readonly adding: number
  readonly onRemove: (attachment: AgentAttachment) => void
}): ReactNode {
  if (props.attachments.length === 0 && props.adding === 0) return null
  return (
    <ul
      aria-label="Attached files"
      data-testid="composer-attachments"
      className="flex min-w-0 flex-wrap gap-1.5 px-4 pt-3"
    >
      {props.attachments.map((attachment) => (
        <li key={attachment.id} className="flex min-w-0">
          <AttachmentChip attachment={attachment} onRemove={() => props.onRemove(attachment)} />
        </li>
      ))}
      {props.adding > 0 ? (
        <li
          role="status"
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-xs text-muted-foreground ring-1 ring-border ring-inset"
        >
          <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
          Attaching…
        </li>
      ) : null}
    </ul>
  )
}

/** The files a queued or sent prompt carries, as labels. */
export function AttachmentList(props: {
  readonly attachments: ReadonlyArray<AgentAttachment>
  readonly className?: string | undefined
}): ReactNode {
  if (props.attachments.length === 0) return null
  return (
    <ul aria-label="Attached files" className={cn('flex min-w-0 flex-wrap gap-1', props.className)}>
      {props.attachments.map((attachment) => (
        <li key={attachment.id} className="flex min-w-0">
          <AttachmentChip attachment={attachment} />
        </li>
      ))}
    </ul>
  )
}

/** The toolbar's paperclip: opens the system file picker. */
export function ComposerAttachButton(props: { readonly onPick: () => void }): ReactNode {
  return (
    <TooltipWrapper label="Attach files" side="top" sideOffset={undefined} align={undefined}>
      <ToolbarPillButton
        aria-label="Attach files"
        data-testid="composer-attach"
        className="size-7 shrink-0 justify-center px-0"
        onClick={props.onPick}
      >
        <Paperclip className="size-4" aria-hidden />
      </ToolbarPillButton>
    </TooltipWrapper>
  )
}
