import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Plus, X } from 'lucide-react'
import { useSettingsInlineEscape } from '@/components/settings/use-settings-inline-escape'
import { Input } from '@/components/ui/input'
import { SHELL_ARGUMENT_LIMIT, shellArgumentError } from '@/lib/shell/shell-settings'

/**
 * A shell's startup arguments as removable chips, with an inline field for one more. Every add
 * and remove is handed straight to the parent, which saves it: there is no draft list to apply.
 */
export function ShellArgumentChips(props: {
  readonly args: ReadonlyArray<string>
  /** Shown in place of chips while the list is empty. */
  readonly emptyLabel: string
  readonly onAdd: (argument: string) => void
  readonly onRemove: (index: number) => void
}): ReactNode {
  const { args, onAdd, onRemove } = props
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const full = args.length >= SHELL_ARGUMENT_LIMIT

  // A stable callback ref focuses the field when "Add argument" mounts it, without `autoFocus`.
  const focusInput = useCallback((node: HTMLInputElement | null) => {
    if (node !== null) node.focus()
  }, [])

  // Set when the field is dismissed, so the blur its removal can cause does not add the draft.
  const dismissedRef = useRef(false)
  const close = useCallback((): void => {
    dismissedRef.current = true
    setDraft('')
    setError(null)
    setAdding(false)
  }, [])
  const containerRef = useRef<HTMLDivElement | null>(null)
  useSettingsInlineEscape(containerRef, adding, close)
  const commit = (): void => {
    const argument = draft.trim()
    if (argument.length === 0) {
      close()
      return
    }
    const problem = shellArgumentError(argument)
    if (problem !== null) {
      setError(problem)
      return
    }
    onAdd(argument)
    close()
  }

  // The same argument can appear twice (two `-o`), so a chip's key counts its occurrence.
  const occurrences = new Map<string, number>()
  const chips = args.map((argument, index) => {
    const occurrence = occurrences.get(argument) ?? 0
    occurrences.set(argument, occurrence + 1)
    return { argument, index, key: `${argument}#${occurrence}` }
  })

  return (
    <div ref={containerRef} className="flex max-w-full flex-col items-end gap-1 max-md:items-start">
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2 max-md:justify-start">
        {args.length === 0 && !adding ? (
          <span className="text-ui-xs text-muted-foreground">{props.emptyLabel}</span>
        ) : null}
        {chips.map((chip) => (
          <span
            key={chip.key}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-foreground/3 px-2 py-1 font-mono text-code-xs"
          >
            <span className="min-w-0 break-all">{chip.argument}</span>
            <button
              type="button"
              onClick={() => onRemove(chip.index)}
              aria-label={`Remove argument ${chip.argument}`}
              className="shrink-0 rounded-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <X className="size-3" aria-hidden />
            </button>
          </span>
        ))}
        {adding ? (
          <Input
            ref={focusInput}
            value={draft}
            placeholder="-l"
            spellCheck={false}
            aria-label="New startup argument"
            aria-invalid={error !== null}
            className="h-7 w-28"
            font="mono"
            size="xs"
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commit()
              } else if (event.key === 'Escape') {
                close()
              }
            }}
            onBlur={() => {
              if (!dismissedRef.current) commit()
            }}
          />
        ) : (
          <button
            type="button"
            disabled={full}
            onClick={() => {
              dismissedRef.current = false
              setAdding(true)
            }}
            data-testid="settings-shell-add-argument"
            className="inline-flex items-center gap-1 rounded-md border border-dashed border-border/60 px-2 py-1 text-ui-xs text-muted-foreground transition-colors outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
          >
            <Plus className="size-3" aria-hidden />
            Add argument
          </button>
        )}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
