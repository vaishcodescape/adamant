import { useCallback, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { type AgentMode } from '@adamant/desktop-contract'
import { COMPOSER_EDITOR_CLASSNAME } from '@/components/home/composer/composer-editor-classnames'
import { SlashCommandMenu } from '@/components/home/composer/slash-command-menu'
import { Textarea } from '@/components/ui/textarea'
import { useSlashCommandsQuery } from '@/hooks/api/use-slash-commands'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { SlashCommandChip } from '@/components/home/composer/slash-command-chip'
import {
  applySlashItem,
  attachedCommand,
  withCommand,
  rankSlashItems,
  slashMenuItems,
  slashQuery,
  type SlashMenuItem,
} from '@/lib/composer/slash-commands'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

/** Where `/` looks for skills and commands, and what a local command does. Null: no `/` menu. */
export interface ComposerSlashOptions {
  /** The folder the agent works in; null lists only the user's own skills and commands. */
  readonly folderPath: string | null
  readonly onLocalCommand: (mode: AgentMode) => void
}

interface ComposerEditorProps {
  readonly ref: Ref<HTMLTextAreaElement>
  readonly value: string
  readonly placeholder: string
  /** True while a send is in flight: the text stays readable and focused, but fixed. */
  readonly readOnly: boolean
  /** Off for Repair, whose text is a SHA or a link and would be underlined end to end. */
  readonly spellCheck: boolean
  readonly onChange: (value: string) => void
  readonly onSubmit: () => void
  /** ⌘Enter while a turn is running: run this draft next, ahead of the queue. */
  readonly onSteer?: (() => void) | null
  readonly slash?: ComposerSlashOptions | null
  /** Files pasted into the prompt (a screenshot, a copied file). Absent: a paste is only text. */
  readonly onPasteFiles?: ((files: File[]) => void) | undefined
}

const NO_ITEMS: SlashMenuItem[] = []

/** Shown while a turn is running: Enter waits, the chord runs this draft next. */
export function queueSteerPlaceholder(): string {
  return `Enter to queue · ${formatChordForDisplay('mod+enter')} to steer this turn`
}

export function ComposerEditor({
  ref,
  value,
  placeholder,
  readOnly,
  spellCheck,
  onChange,
  onSubmit,
  onSteer = null,
  slash = null,
  onPasteFiles,
}: ComposerEditorProps): ReactNode {
  const local = useRef<HTMLTextAreaElement | null>(null)
  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      local.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref !== null && ref !== undefined) ref.current = node
    },
    [ref],
  )
  const [caret, setCaret] = useState(0)
  // Escape closes the menu for the `/` being typed; it opens again for a new one.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const menuId = useId()

  const chosenProvider = useComposerStore((state) => state.provider)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  // Read for the menu and for a chip alike: both start with `/`.
  const catalog = useSlashCommandsQuery(
    slash?.folderPath ?? null,
    provider,
    slash !== null && value.trimStart().startsWith('/'),
  )
  // The draft stays `/name request`, which is what is sent; the chip stands for `/name ` and the
  // textarea edits only the request after it.
  const chip = slash === null ? null : attachedCommand(value, catalog.data ?? [])
  const shown = chip === null ? value : chip.rest
  const setShown = (text: string): void =>
    onChange(chip === null ? text : withCommand(chip.command, text))

  const query = slash === null || readOnly || chip !== null ? null : slashQuery(shown, caret)
  const open = query !== null && dismissedFor !== shown.slice(0, caret)
  const items = open ? rankSlashItems(slashMenuItems(catalog.data ?? []), query) : NO_ITEMS
  const highlighted = Math.min(active, Math.max(items.length - 1, 0))

  const syncCaret = (): void => setCaret(local.current?.selectionStart ?? 0)
  const placeCaret = (at: number): void => {
    setCaret(at)
    // The textarea takes the new value on the next render; the caret follows it there.
    requestAnimationFrame(() => {
      local.current?.focus()
      local.current?.setSelectionRange(at, at)
    })
  }

  const pick = (item: SlashMenuItem): void => {
    const next = applySlashItem(shown, caret, item)
    if (item.origin === 'local') slash?.onLocalCommand(item.mode)
    onChange(next.value)
    setActive(0)
    // A picked skill becomes the chip, and the caret starts the request after it.
    placeCaret(item.origin === 'catalog' ? 0 : next.caret)
  }

  /** Takes the chip off and keeps the request typed after it. */
  const removeChip = (): void => {
    if (chip === null) return
    onChange(chip.rest)
    placeCaret(0)
  }

  return (
    <div className="relative min-w-0">
      {open ? (
        <SlashCommandMenu
          id={menuId}
          items={items}
          highlighted={highlighted}
          loading={catalog.isPending}
          onHover={setActive}
          onPick={pick}
        />
      ) : null}
      <div className="flex min-w-0 items-start gap-1.5">
        {chip === null ? null : (
          <SlashCommandChip
            command={chip.command}
            onRemove={readOnly ? undefined : removeChip}
            className="mt-1"
          />
        )}
        <Textarea
          ref={setRef}
          variant="bare"
          rows={1}
          value={shown}
          placeholder={
            chip === null
              ? placeholder
              : (chip.command.argumentHint ?? `What should /${chip.command.name} do?`)
          }
          aria-label={placeholder}
          aria-busy={readOnly || undefined}
          aria-expanded={slash === null ? undefined : open}
          aria-controls={open ? menuId : undefined}
          aria-activedescendant={open && items.length > 0 ? `${menuId}-${highlighted}` : undefined}
          readOnly={readOnly}
          spellCheck={spellCheck}
          autoCapitalize={spellCheck ? undefined : 'off'}
          autoCorrect={spellCheck ? undefined : 'off'}
          data-composer-editor=""
          data-testid="composer-editor"
          className={COMPOSER_EDITOR_CLASSNAME}
          onChange={(event) => {
            setShown(event.target.value)
            setCaret(event.target.selectionStart)
            setActive(0)
          }}
          onSelect={syncCaret}
          onPaste={(event) => {
            if (onPasteFiles === undefined || readOnly) return
            const files = Array.from(event.clipboardData.files)
            // Text copied from a document often carries a picture of itself too; the text is
            // what was meant, so only a paste with no text becomes an attachment.
            if (files.length === 0 || event.clipboardData.getData('text/plain').length > 0) return
            event.preventDefault()
            onPasteFiles(files)
          }}
          onKeyDown={(event) => {
            if (open && items.length > 0) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setActive((highlighted + step + items.length) % items.length)
                return
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                if (event.nativeEvent.isComposing) return
                event.preventDefault()
                const item = items[highlighted]
                if (item !== undefined) pick(item)
                return
              }
            }
            if (open && event.key === 'Escape') {
              event.preventDefault()
              setDismissedFor(shown.slice(0, caret))
              return
            }
            // Backspace at the very start takes the chip off, as it would delete the text before it.
            if (
              chip !== null &&
              event.key === 'Backspace' &&
              event.currentTarget.selectionStart === 0 &&
              event.currentTarget.selectionEnd === 0
            ) {
              event.preventDefault()
              removeChip()
              return
            }
            // Enter queues. ⌘Enter steers when a turn is already running. Shift+Enter is the
            // newline. A composing IME uses Enter to commit its candidate, which must not send.
            if (event.key !== 'Enter' || event.shiftKey || event.altKey) return
            if (event.nativeEvent.isComposing) return
            event.preventDefault()
            if ((event.metaKey || event.ctrlKey) && onSteer !== null) onSteer()
            else onSubmit()
          }}
        />
      </div>
    </div>
  )
}
