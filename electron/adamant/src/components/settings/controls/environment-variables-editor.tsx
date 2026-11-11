import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useSettingsInlineEscape } from '@/components/settings/use-settings-inline-escape'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  ENVIRONMENT_VARIABLE_LIMIT,
  environmentNameError,
  environmentValueError,
  hasEdgeWhitespace,
  withEnvironmentVariable,
  withoutEnvironmentVariable,
  type TerminalEnvironment,
} from '@/lib/shell/shell-settings'
import { cn } from '@/lib/utils'

// Name, value and the row's actions. Below `sm` the value drops to a line of its own under the
// name, and the actions stay beside the name.
const GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)_4.75rem]'
const VALUE_PLACEMENT = 'col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto'
const ACTIONS_PLACEMENT =
  'col-start-2 row-start-1 justify-self-end sm:col-start-auto sm:row-start-auto sm:justify-self-center'

/** Which row is open for editing: a saved variable by name, the new-variable row, or none. */
type Editing =
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'saved'; readonly name: string }

/**
 * The extra environment variables as a small table: one row per variable, edited in place, and
 * a row to add one. Each apply and each remove is handed to the parent as the whole new table,
 * so there is nothing to save separately.
 */
export function EnvironmentVariablesEditor(props: {
  readonly environment: TerminalEnvironment
  readonly onChange: (environment: TerminalEnvironment) => void
}): ReactNode {
  const { environment, onChange } = props
  const [editing, setEditing] = useState<Editing>({ kind: 'none' })
  const entries = Object.entries(environment)
  const names = entries.map(([name]) => name)
  const full = entries.length >= ENVIRONMENT_VARIABLE_LIMIT
  const stopEditing = useCallback(() => setEditing({ kind: 'none' }), [])

  return (
    <div
      className="overflow-hidden rounded-lg border border-border/60"
      data-testid="settings-shell-environment"
    >
      <div
        className={cn(
          GRID,
          'hidden border-b border-border/40 bg-foreground/3 px-3 py-2 text-ui-xs font-medium text-muted-foreground sm:grid',
        )}
      >
        <span>Name</span>
        <span>Value</span>
        <span className="sr-only">Actions</span>
      </div>
      {entries.length === 0 && editing.kind !== 'new' ? (
        <div className="px-3 py-5 text-center text-ui-sm text-muted-foreground">
          No extra variables. New terminals start with your own environment.
        </div>
      ) : null}
      {entries.length > 0 ? (
        <ul className="divide-y divide-border/40">
          {entries.map(([name, value]) =>
            editing.kind === 'saved' && editing.name === name ? (
              <li key={name}>
                <EnvironmentVariableForm
                  initialName={name}
                  initialValue={value}
                  otherNames={names.filter((other) => other !== name)}
                  onSubmit={(nextName, nextValue) => {
                    onChange(withEnvironmentVariable(environment, name, nextName, nextValue))
                    stopEditing()
                  }}
                  onCancel={stopEditing}
                />
              </li>
            ) : (
              <li key={name} className={cn(GRID, 'px-3 py-2')} data-testid="settings-shell-env-row">
                <code className="min-w-0 truncate font-mono text-code-xs text-foreground select-text">
                  {name}
                </code>
                <code
                  className={cn(
                    VALUE_PLACEMENT,
                    'min-w-0 truncate font-mono text-code-xs text-muted-foreground select-text',
                  )}
                >
                  {value.length === 0 ? <span className="font-sans italic">empty</span> : value}
                </code>
                <div className={cn(ACTIONS_PLACEMENT, 'flex')}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="muted"
                    aria-label={`Edit ${name}`}
                    onClick={() => setEditing({ kind: 'saved', name })}
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="muted-destructive"
                    aria-label={`Remove ${name}`}
                    onClick={() => onChange(withoutEnvironmentVariable(environment, name))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      ) : null}
      {editing.kind === 'new' ? (
        <div className={cn(entries.length > 0 && 'border-t border-border/40')}>
          <EnvironmentVariableForm
            initialName=""
            initialValue=""
            otherNames={names}
            onSubmit={(name, value) => {
              onChange(withEnvironmentVariable(environment, null, name, value))
              stopEditing()
            }}
            onCancel={stopEditing}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/40 px-3 py-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={full}
            data-testid="settings-shell-add-variable"
            onClick={() => setEditing({ kind: 'new' })}
          >
            <Plus data-icon="inline-start" />
            Add a variable
          </Button>
          {full ? (
            <p className="text-ui-xs text-muted-foreground">
              {ENVIRONMENT_VARIABLE_LIMIT} variables is the most this table holds.
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}

/** One row open for editing: a name, a value, and Apply or Discard. Nothing is saved until Apply. */
function EnvironmentVariableForm(props: {
  readonly initialName: string
  readonly initialValue: string
  readonly otherNames: ReadonlyArray<string>
  readonly onSubmit: (name: string, value: string) => void
  readonly onCancel: () => void
}): ReactNode {
  const { onCancel } = props
  const [name, setName] = useState(props.initialName)
  const [value, setValue] = useState(props.initialValue)
  const [error, setError] = useState<string | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)
  useSettingsInlineEscape(formRef, true, onCancel)
  // A stable callback ref puts the caret in the name when the row opens, without `autoFocus`.
  const focusName = useCallback((node: HTMLInputElement | null) => {
    if (node !== null) node.focus()
  }, [])

  const submit = (): void => {
    const trimmedName = name.trim()
    const problem =
      environmentNameError(trimmedName, props.otherNames) ?? environmentValueError(value)
    if (problem !== null) {
      setError(problem)
      return
    }
    props.onSubmit(trimmedName, value)
  }
  const onKeyDown = (event: { key: string; preventDefault: () => void }): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      submit()
    } else if (event.key === 'Escape') {
      onCancel()
    }
  }

  return (
    <div ref={formRef} className="flex flex-col gap-1 px-3 py-2">
      <div className={GRID}>
        <Input
          ref={focusName}
          value={name}
          spellCheck={false}
          placeholder="NODE_ENV"
          aria-label="Variable name"
          aria-invalid={error !== null}
          className="h-8"
          font="mono"
          size="xs"
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          onKeyDown={onKeyDown}
        />
        <Input
          value={value}
          spellCheck={false}
          placeholder="value"
          aria-label="Variable value"
          className={cn(VALUE_PLACEMENT, 'h-8')}
          font="mono"
          size="xs"
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
          onKeyDown={onKeyDown}
        />
        <div className={cn(ACTIONS_PLACEMENT, 'flex')}>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={name.trim().length === 0}
            aria-label="Apply variable"
            onClick={submit}
          >
            <Check className="size-4 text-[var(--term-ansi-green)]" />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Discard changes"
            onClick={onCancel}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      )}
      {hasEdgeWhitespace(value) ? (
        <p className="flex flex-wrap items-center gap-x-2 text-ui-xs text-muted-foreground">
          The value starts or ends with a space, and it is passed on exactly as written.
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            onClick={() => setValue(value.trim())}
          >
            Trim spaces
          </Button>
        </p>
      ) : null}
    </div>
  )
}
