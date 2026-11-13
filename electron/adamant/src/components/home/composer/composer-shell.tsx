import { type ReactNode } from 'react'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import {
  ComposerNarrowContext,
  useComposerNarrowObserver,
} from '@/components/home/composer/composer-narrow'

interface ComposerShellProps {
  /** The queue and changed files, in their own card above the editor. */
  readonly strip: ReactNode
  /** Slot for the editor surface. */
  readonly editor: ReactNode
  /** Slot for the bottom toolbar (chips and Send). */
  readonly toolbar: ReactNode
}

/** The prompt's card: the editor over its toolbar, on one ringed surface. */
export function ComposerShell(props: ComposerShellProps): ReactNode {
  const { ref: narrowRef, isNarrow } = useComposerNarrowObserver()
  const focusEditor = useFocusComposerEditor()
  return (
    <ComposerNarrowContext value={isNarrow}>
      <div ref={narrowRef} className="@container flex flex-col gap-2">
        {props.strip}
        <div
          data-composer-shell=""
          className="group/composer-shell relative rounded-lg bg-foreground/3 ring-1 ring-border ring-inset focus-within:ring-ring/30"
        >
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
