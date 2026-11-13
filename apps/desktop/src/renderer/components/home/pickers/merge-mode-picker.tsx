import { useRef, type ReactNode } from 'react'
import { GitMerge, TriangleAlert } from 'lucide-react'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import {
  findMergeModeOption,
  MERGE_MODE_OPTIONS,
  openSettingsSection,
  type MergeModeId,
} from '@/components/home/data/composer-options'
import { MenuOptionBody } from '@/components/home/pickers/menu-option-body'
import { NarrowOnlyTooltip } from '@/components/home/toolbar/narrow-only-tooltip'
import { ToolbarMenuPill } from '@/components/home/toolbar/toolbar-buttons'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useSettingsQuery, useSettingsSetAutoMergeMutation } from '@/hooks/api/use-settings'

/**
 * The Merge mode pill: whether Adamant merges the pull request it opens. It reads and writes
 * the same account setting as Settings ▸ Merge mode, so it applies to every heal, not only the
 * one about to start.
 */
export function MergeModePicker(props: { readonly disabled: boolean }): ReactNode {
  const settings = useSettingsQuery()
  const setAutoMerge = useSettingsSetAutoMergeMutation()
  const focusEditor = useFocusComposerEditor()
  // Set by the trailing Settings item for the close it causes: that close must not pull focus
  // back to the prompt, which sits behind the Settings surface the item just opened.
  const openingSettingsRef = useRef(false)

  const current: MergeModeId | null =
    settings.data === undefined ? null : settings.data.autoMerge ? 'auto' : 'manual'
  const option = current === null ? null : findMergeModeOption(current)
  const busy = settings.isPending || setAutoMerge.isPending
  const failure = settings.isError
    ? settings.error.message
    : setAutoMerge.isError
      ? setAutoMerge.error.message
      : null
  const label = option === null ? 'Merge mode' : option.label
  const accessibleLabel = option === null ? 'Merge mode' : `Merge mode: ${option.label}`

  return (
    <DropdownMenu>
      <NarrowOnlyTooltip label={accessibleLabel}>
        <DropdownMenuTrigger asChild>
          <ToolbarMenuPill
            aria-label={accessibleLabel}
            label={label}
            disabled={props.disabled}
            icon={<MergeModeGlyph busy={busy} failed={failure !== null} option={current} />}
          />
        </DropdownMenuTrigger>
      </NarrowOnlyTooltip>
      <DropdownMenuContent
        align="start"
        className="min-w-[min(90vw,20rem)]"
        onCloseAutoFocus={(event) => {
          if (openingSettingsRef.current) {
            openingSettingsRef.current = false
            event.preventDefault()
            return
          }
          if (focusEditor()) event.preventDefault()
        }}
      >
        <DropdownMenuRadioGroup
          value={current ?? ''}
          onValueChange={(next) => {
            if (busy || current === null || next === current) return
            if (next === 'auto' || next === 'manual') setAutoMerge.mutate(next === 'auto')
          }}
        >
          {MERGE_MODE_OPTIONS.map((mode) => {
            const OptionIcon = mode.icon
            return (
              <DropdownMenuRadioItem
                key={mode.id}
                value={mode.id}
                // Until the account's setting has loaded there is nothing to switch from.
                disabled={busy || current === null}
                className="items-start gap-2"
              >
                <OptionIcon className="mt-0.5 size-4 text-muted-foreground" />
                <MenuOptionBody label={mode.label} description={mode.description} />
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        {failure === null ? null : (
          <p role="alert" className="px-1.5 py-1 text-ui-xs text-pretty text-destructive">
            {failure}
          </p>
        )}
        <DropdownMenuSeparator />
        {settings.isError ? (
          <DropdownMenuItem onSelect={() => void settings.refetch()}>Try again</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          onSelect={() => {
            openingSettingsRef.current = true
            openSettingsSection('merge-mode')
          }}
        >
          Merge mode settings…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MergeModeGlyph(props: {
  readonly busy: boolean
  readonly failed: boolean
  readonly option: MergeModeId | null
}): ReactNode {
  if (props.busy) {
    return (
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <AgentSpinningDots
          className={undefined}
          testId="composer-merge-mode-pending"
          variant={undefined}
          tone="muted"
        />
      </span>
    )
  }
  if (props.failed) return <TriangleAlert className="size-4 shrink-0 text-warning-foreground" />
  const Icon = props.option === null ? GitMerge : findMergeModeOption(props.option).icon
  return <Icon className="size-4 shrink-0" />
}
