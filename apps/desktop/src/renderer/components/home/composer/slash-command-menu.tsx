import { type ReactNode } from 'react'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { type SlashMenuItem } from '@/lib/composer/slash-commands'
import { cn } from '@/lib/utils'

const KIND_LABEL = { skill: 'Skill', command: 'Command' } as const

/** What a row is, in a word: Adamant's own, or a skill or command and whose it is. */
function badgeOf(item: SlashMenuItem): string {
  if (item.origin === 'local') return 'Adamant'
  return item.source === 'project'
    ? `Project ${KIND_LABEL[item.kind].toLowerCase()}`
    : KIND_LABEL[item.kind]
}

/**
 * The `/` menu above the composer. The textarea keeps focus and drives it (arrows move, Enter or
 * Tab picks, Escape closes), so the rows are pointer targets and `aria-activedescendant` targets,
 * never focus stops.
 */
export function SlashCommandMenu(props: {
  readonly id: string
  readonly items: readonly SlashMenuItem[]
  readonly highlighted: number
  readonly loading: boolean
  readonly onHover: (index: number) => void
  readonly onPick: (item: SlashMenuItem) => void
}): ReactNode {
  return (
    <div
      className="absolute bottom-full left-0 z-50 mb-2 w-[min(100%,30rem)] overflow-hidden rounded-lg border border-border/70 bg-popover text-popover-foreground shadow-lg"
      data-testid="slash-command-menu"
    >
      <ul
        id={props.id}
        role="listbox"
        aria-label="Commands and skills"
        className="max-h-[min(50vh,18rem)] overflow-y-auto overscroll-contain p-1"
      >
        {props.items.map((item, index) => (
          <li
            key={`${item.origin}:${item.name}`}
            id={`${props.id}-${String(index)}`}
            role="option"
            aria-selected={index === props.highlighted}
            data-testid="slash-command-row"
            data-name={item.name}
            className={cn(
              'flex min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5',
              index === props.highlighted && 'bg-accent',
            )}
            onMouseEnter={() => props.onHover(index)}
            // Down, not click: a click would blur the textarea before the pick lands.
            onMouseDown={(event) => {
              event.preventDefault()
              props.onPick(item)
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="shrink-0 font-mono text-ui-sm text-foreground">/{item.name}</span>
                {item.argumentHint === null ? null : (
                  <span className="truncate font-mono text-ui-xs text-muted-foreground">
                    {item.argumentHint}
                  </span>
                )}
              </span>
              <span className="line-clamp-2 text-ui-xs text-muted-foreground">
                {item.description}
              </span>
            </span>
            <span className="shrink-0 rounded border border-border/60 px-1 text-ui-xs text-muted-foreground">
              {badgeOf(item)}
            </span>
          </li>
        ))}
      </ul>
      {props.loading ? (
        <div className="flex items-center gap-2 border-t border-border/50 px-3 py-1.5 text-ui-xs text-muted-foreground">
          <AgentSpinningDots className="size-3" testId={undefined} variant="dots" />
          Looking for skills…
        </div>
      ) : props.items.length === 0 ? (
        <p className="px-3 py-2 text-ui-xs text-muted-foreground">No matching command or skill.</p>
      ) : null}
    </div>
  )
}
