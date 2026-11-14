import { useState, type DragEvent, type ReactNode } from 'react'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import {
  ComposerNarrowContext,
  useComposerNarrowObserver,
} from '@/components/home/composer/composer-narrow'
import { cn } from '@/lib/utils'

interface ComposerShellProps {
  /** The queue and changed files, in their own card above the editor. */
  readonly strip: ReactNode
  /** The files attached to the draft, drawn over the text inside the card. */
  readonly attachments?: ReactNode
  /** Files dropped on the card. Absent: the card is not a drop target. */
  readonly onDropFiles?: ((files: File[]) => void) | undefined
  /** Slot for the editor surface. */
  readonly editor: ReactNode
  /** Slot for the bottom toolbar (chips and Send). */
  readonly toolbar: ReactNode
}

/** The prompt's card: the editor over its toolbar, on one ringed surface. */
export function ComposerShell(props: ComposerShellProps): ReactNode {
  const { ref: narrowRef, isNarrow } = useComposerNarrowObserver()
  const focusEditor = useFocusComposerEditor()
  const { onDropFiles } = props
  const [dropping, setDropping] = useState(false)
  // Only a drag that carries files is taken: dragged text still lands in the editor as text.
  const carriesFiles = (event: DragEvent): boolean =>
    onDropFiles !== undefined && event.dataTransfer.types.includes('Files')
  return (
    <ComposerNarrowContext value={isNarrow}>
      <div ref={narrowRef} className="@container flex flex-col gap-2">
        {props.strip}
        <div
          data-composer-shell=""
          data-dropping={dropping || undefined}
          className={cn(
            'group/composer-shell relative rounded-lg bg-foreground/3 ring-1 ring-border ring-inset focus-within:ring-ring/30',
            dropping && 'bg-primary/5 ring-2 ring-primary/50 focus-within:ring-primary/50',
          )}
          onDragEnter={(event) => {
            if (!carriesFiles(event)) return
            event.preventDefault()
            setDropping(true)
          }}
          onDragOver={(event) => {
            if (!carriesFiles(event)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDragLeave={(event) => {
            // Leaving for a child is still inside the card.
            if (
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            )
              return
            setDropping(false)
          }}
          onDrop={(event) => {
            if (!carriesFiles(event)) return
            event.preventDefault()
            setDropping(false)
            onDropFiles?.(Array.from(event.dataTransfer.files))
            focusEditor()
          }}
        >
          {props.attachments}
          <div
            data-composer-editor-frame=""
            className="px-4 pt-4"
            onMouseDown={(event) => {
              // The frame's padding reads as part of the text field, so a press there lands
              // the caret in the editor instead of blurring it.
              if (event.target !== event.currentTarget) return
              event.preventDefault()
              focusEditor()
            }}
          >
            {props.editor}
          </div>
          {props.toolbar}
        </div>
      </div>
    </ComposerNarrowContext>
  )
}
