import { useEffect, useRef, type ReactNode } from 'react'
import { attachView, detachView } from '@/lib/editor/editor-session'
import { type BufferKey } from '@/stores/editor/editor-buffers'

/**
 * Shows one editor buffer. The buffer itself lives in the editor session, so this only mounts
 * a view of it: unmounting (switching tabs, closing a split) keeps the text, the undo history
 * and the scroll for the next time the file is shown.
 */
export function CodeEditor(props: {
  readonly bufferKey: BufferKey
  readonly autoFocus: boolean
  readonly label: string
}): ReactNode {
  const host = useRef<HTMLDivElement | null>(null)
  const { bufferKey, autoFocus } = props
  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    const view = attachView(bufferKey, parent)
    if (view === null) return
    view.contentDOM.setAttribute('aria-label', props.label)
    if (autoFocus) view.focus()
    return () => detachView(bufferKey, view)
    // The label only names the view for assistive tech; a new one never needs a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bufferKey, autoFocus])
  return (
    <div
      ref={host}
      data-testid="code-editor"
      className="min-h-0 flex-1 overflow-hidden [&_.cm-editor]:h-full"
    />
  )
}
