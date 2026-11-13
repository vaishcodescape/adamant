import { useEffect, useRef, type ReactNode } from 'react'
import { type LucideIcon } from 'lucide-react'
import { useTabBodySelected } from '@/components/epic-canvas/canvas/tab-body-selected-context'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'

/** One thing a new pane can become. */
export interface PaneLauncherItem {
  readonly id: string
  readonly label: string
  readonly icon: LucideIcon
  /** Other words a search should find it by. */
  readonly keywords: ReadonlyArray<string>
  readonly onSelect: () => void
}

/**
 * An empty pane that asks what it should hold: a search over the surface's views, and the list.
 * Picking one turns this pane into it. It is what a split opens into, so the new half is never
 * a copy of the old one.
 */
export function PaneLauncher(props: {
  readonly testId: string
  readonly items: ReadonlyArray<PaneLauncherItem>
}): ReactNode {
  const selected = useTabBodySelected()
  const inputRef = useRef<HTMLInputElement | null>(null)
  // The search takes the keyboard whenever this pane comes to the front.
  useEffect(() => {
    if (selected) inputRef.current?.focus({ preventScroll: true })
  }, [selected])
  return (
    <div
      className="flex h-full min-h-0 flex-col px-2 pt-2"
      data-testid={`${props.testId}-launcher`}
    >
      <Command variant="embedded" selection="flat" className="min-h-0 flex-1" loop>
        <CommandInput ref={inputRef} placeholder="Open into pane…" />
        <CommandList className="max-h-none min-h-0 flex-1 pt-2">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          <CommandGroup heading="Open into pane">
            {props.items.map((item) => {
              const Icon = item.icon
              return (
                <CommandItem
                  key={item.id}
                  value={item.label}
                  keywords={[...item.keywords]}
                  onSelect={item.onSelect}
                  className="py-2.5 text-ui-base"
                  data-testid={`${props.testId}-launcher-${item.id}`}
                >
                  <Icon className="text-muted-foreground" />
                  {item.label}
                </CommandItem>
              )
            })}
          </CommandGroup>
        </CommandList>
      </Command>
    </div>
  )
}
