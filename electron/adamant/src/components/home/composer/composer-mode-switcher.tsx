import { type ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { type ComposerMode } from '@/stores/composer/composer-store'

interface ComposerModeSwitcherProps {
  readonly mode: ComposerMode
  readonly disabled: boolean
  readonly onSwitch: () => void
}

// What the OTHER mode is for, since the button names it without saying what it does.
const NEXT_MODE: Readonly<Record<ComposerMode, { readonly label: string; readonly hint: string }>> =
  {
    repair: { label: 'Agent', hint: 'Write a task for your own Claude Code, Codex or Cursor' },
    agent: {
      label: 'Healing',
      hint: 'Watch automatic healing and switch it on or off per repository',
    },
  }

export function ComposerModeSwitcher(props: ComposerModeSwitcherProps): ReactNode {
  const next = NEXT_MODE[props.mode]
  return (
    <TooltipWrapper label={next.hint} side="top" sideOffset={undefined} align="start">
      <button
        type="button"
        aria-label={`Switch to ${next.label} mode`}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-ui-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
        disabled={props.disabled}
        onClick={props.onSwitch}
      >
        <ArrowLeftRight className="size-3 shrink-0" />
        Switch to {next.label}
      </button>
    </TooltipWrapper>
  )
}
