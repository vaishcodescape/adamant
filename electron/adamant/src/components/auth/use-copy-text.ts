import { useCallback, useEffect, useRef, useState } from 'react'

/** How long "Copied" stays up, the value Traycer's sign-in fields use. */
export const COPY_CONFIRMATION_RESET_MS = 1600

/**
 * Copies text from a click. The renderer is denied every permission (main's `denyPermissions`),
 * the async clipboard's among them, so a refused `writeText` falls back to the selection-based
 * copy, which needs no permission inside a user gesture.
 */
async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    const field = document.createElement('textarea')
    field.value = value
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.append(field)
    field.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      // execCommand throws when the document refuses the copy. `copied` stays false.
    }
    field.remove()
    return copied
  }
}

export function useCopyText(): {
  readonly copied: boolean
  readonly failed: boolean
  readonly copy: (value: string) => void
} {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )
  const copy = useCallback((value: string) => {
    void copyText(value).then((ok) => {
      setState(ok ? 'copied' : 'failed')
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        timer.current = null
        setState('idle')
      }, COPY_CONFIRMATION_RESET_MS)
    })
  }, [])
  return { copied: state === 'copied', failed: state === 'failed', copy }
}
