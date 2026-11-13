import { type ReactNode } from 'react'
import { Sparkles, SquareTerminal, X } from 'lucide-react'
import { type SlashCommand } from '@adamant/desktop-contract'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { cn } from '@/lib/utils'

/** What hovering the chip says: what the skill is for, and what sending it does. */
function chipExplanation(command: SlashCommand): ReactNode {
  const whose = command.source === 'project' ? "This repository's" : 'Your'
  return (
    <span className="flex max-w-80 flex-col gap-1">
      <span>{command.description || `/${command.name}`}</span>
      <span className="text-muted-foreground">
        {whose} {command.kind}. Its instructions are sent with your request.
      </span>
    </span>
  )
}

/**
 * A picked skill or command, shown as one token instead of its instructions, in the composer and
 * in the messages it sent. With `onRemove` (the composer) it has a remove button; the text after it
 * is the request.
 */
export function SlashCommandChip(props: {
  readonly command: SlashCommand
  readonly onRemove?: (() => void) | undefined
  readonly className?: string | undefined
}): ReactNode {
  const { command } = props
  const Icon = command.kind === 'skill' ? Sparkles : SquareTerminal
  return (
    <TooltipWrapper label={chipExplanation(command)} side="top" sideOffset={6} align="start">
      <span
        className={cn(
          'inline-flex max-w-full shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 py-0.5 pr-1 pl-1.5 align-middle text-ui-xs font-medium text-foreground',
          props.className,
        )}
        data-testid="slash-command-chip"
        data-name={command.name}
      >
        <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
        <span className="truncate font-mono">/{command.name}</span>
        <span className="sr-only">
          {command.kind}: {command.description}
        </span>
        {props.onRemove === undefined ? null : (
          <button
            type="button"
            aria-label={`Remove ${command.name}`}
            className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            // Down, not click: the composer keeps focus.
            onMouseDown={(event) => {
              event.preventDefault()
              props.onRemove?.()
            }}
            data-testid="slash-command-chip-remove"
          >
            <X className="size-3" aria-hidden />
          </button>
        )}
      </span>
    </TooltipWrapper>
  )
}
