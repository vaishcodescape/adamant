import { type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { type ModelOption } from '@/lib/providers/model-catalog'
import { cn } from '@/lib/utils'

interface HarnessModelPickerItemProps {
  readonly model: ModelOption
  readonly selected: boolean
  /** Listed but not selectable: the provider's CLI is not installed. */
  readonly disabled: boolean
  readonly onSelect: (model: ModelOption) => void
}

export function HarnessModelPickerItem(props: HarnessModelPickerItemProps): ReactNode {
  const { model, selected, disabled, onSelect } = props
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-selected={selected}
      className={cn(
        'group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ui-sm transition-colors outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring/60',
        // Selected: the prominent persistent state (matches the primary Check). Listed after
        // the hover fill so `cn` lets it win when the selected row is hovered.
        selected && 'bg-accent/70 hover:bg-accent/70',
        disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent',
      )}
      onClick={() => {
        if (disabled) return
        onSelect(model)
      }}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate leading-5 font-medium">{model.label}</span>
        <span className="block truncate text-ui-xs text-muted-foreground">{model.description}</span>
      </span>
      {selected ? (
        <Check className="size-4 shrink-0 text-primary" />
      ) : (
        <span className="size-4 shrink-0" />
      )}
    </button>
  )
}
