import { type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { DEFAULT_APP_ICON } from '@adamant/shared'
import { useAppIconQuery, useAppIconSetMutation } from '@/hooks/api/use-app-icon'
import { desktopBridge } from '@/lib/api/data-client'
import { APP_ICON_OPTIONS } from '@/lib/brand/app-icons'
import { cn } from '@/lib/utils'

/**
 * Chooses the app icon: one tile per design, each showing the icon itself. Picking one changes
 * the Dock (or taskbar) icon at once, so the choice is confirmed where it matters and the tile
 * only has to say which one is in use.
 */
export function AppIconPicker(): ReactNode {
  const current = useAppIconQuery()
  const setIcon = useAppIconSetMutation()
  const available = desktopBridge() !== null
  const selected = setIcon.isPending ? setIcon.variables : (current.data ?? DEFAULT_APP_ICON)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        role="radiogroup"
        aria-label="App icon"
        data-testid="app-icon-picker"
        className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2"
      >
        {APP_ICON_OPTIONS.map((option) => {
          const checked = option.id === selected
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`${option.label}: ${option.description}`}
              disabled={!available}
              data-testid={`app-icon-option-${option.id}`}
              onClick={() => {
                if (!checked) setIcon.mutate(option.id)
              }}
              className={cn(
                'group relative flex flex-col items-center gap-1.5 rounded-lg px-2 pt-2 pb-2.5 text-center transition-colors outline-none',
                'ring-1 ring-inset focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
                checked
                  ? 'bg-primary/10 ring-primary/40'
                  : 'bg-foreground/3 ring-border/60 hover:bg-foreground/6',
              )}
            >
              <img
                src={option.preview}
                alt=""
                draggable={false}
                className="size-16 transition-transform duration-150 group-active:scale-97"
              />
              <span className="text-ui-xs font-medium text-foreground">{option.label}</span>
              {checked ? (
                <span
                  aria-hidden
                  className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground"
                >
                  <Check className="size-3" strokeWidth={3} />
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
      {setIcon.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {setIcon.error.message}
        </p>
      ) : null}
    </div>
  )
}
