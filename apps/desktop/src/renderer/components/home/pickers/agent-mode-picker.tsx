import { type ReactNode } from 'react'
import { AGENT_MODES, type AgentMode } from '@adamant/desktop-contract'
import { useFocusComposerEditor } from '@/components/home/composer/composer-focus-context'
import { AGENT_MODE_OPTIONS, findAgentModeOption } from '@/components/home/data/composer-options'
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

interface AgentModePickerProps {
  readonly value: AgentMode
  readonly disabled: boolean
  readonly onChange: (next: AgentMode) => void
}

/** The Mode pill: whether the agent changes code directly, plans first, debugs, or splits work. */
export function AgentModePicker(props: AgentModePickerProps): ReactNode {
  const { value, disabled, onChange } = props
  const focusEditor = useFocusComposerEditor()
  const current = findAgentModeOption(value)
  const Icon = current.icon
  const accessibleLabel = `Mode: ${current.label}`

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
        onCloseAutoFocus={(event) => {
          if (focusEditor()) event.preventDefault()
        }}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (disabled) return
            const mode = AGENT_MODES.find((candidate) => candidate === next)
            if (mode !== undefined) onChange(mode)
          }}
        >
          {AGENT_MODE_OPTIONS.map((option) => {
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
