import { type ReactNode } from 'react'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { ACCESS_OPTIONS, findAccessOption } from '@/components/home/data/composer-options'
import { MenuOptionBody } from '@/components/home/pickers/menu-option-body'
import { NarrowOnlyTooltip } from '@/components/home/toolbar/narrow-only-tooltip'
import { ToolbarMenuPill } from '@/components/home/toolbar/toolbar-buttons'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ACCESS_MODES, type AccessMode } from '@/stores/composer/composer-store'

interface PermissionsPickerProps {
  readonly value: AccessMode
  readonly disabled: boolean
  readonly onChange: (next: AccessMode) => void
}

/** The Access pill: how much a local agent may do without asking. */
export function PermissionsPicker(props: PermissionsPickerProps): ReactNode {
  const { value, disabled, onChange } = props
  const focusEditor = useFocusComposerEditor()
  const current = findAccessOption(value)
  const Icon = current.icon
  const accessibleLabel = `Access: ${current.label}`

  return (
    <DropdownMenu>
      <NarrowOnlyTooltip label={accessibleLabel}>
        <DropdownMenuTrigger asChild>
          <ToolbarMenuPill
            aria-label={accessibleLabel}
            label={current.label}
            disabled={disabled}
            icon={<Icon className="size-4 shrink-0" />}
          />
        </DropdownMenuTrigger>
      </NarrowOnlyTooltip>
      <DropdownMenuContent
        align="start"
        className="min-w-[min(90vw,20rem)]"
        // Return focus to the editor instead of the pill so the user can keep typing after
        // picking a mode.
        onCloseAutoFocus={(event) => {
          if (focusEditor()) event.preventDefault()
        }}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (disabled) return
            const mode = ACCESS_MODES.find((candidate) => candidate === next)
            if (mode !== undefined) onChange(mode)
          }}
        >
          {ACCESS_OPTIONS.map((option) => {
            const OptionIcon = option.icon
            return (
              <DropdownMenuRadioItem
                key={option.id}
                value={option.id}
                className="items-start gap-2"
              >
                <OptionIcon className="mt-0.5 size-4 text-muted-foreground" />
                <MenuOptionBody label={option.label} description={option.description} />
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
