import { type ReactNode } from 'react'
import { DEFAULT_APP_ICON } from '@adamant/desktop-contract'
import { ChoiceTile } from '@/components/ui/choice-tile'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useAppIconQuery, useAppIconSetMutation } from '@/hooks/api/use-app-icon'
import { desktopBridge } from '@/lib/api/data-client'
import { APP_ICON_OPTIONS } from '@/lib/brand/app-icons'

/**
 * Chooses the app icon: one tile per design, each showing the icon itself. Picking one changes
 * the Dock (or taskbar) icon at once, so the choice is confirmed where it matters and the tile
 * only has to say which one is in use.
 *
 * A real `RadioGroup`, so the arrow keys move between the designs and Tab enters the group once.
 * Each tile's radio is the keyboard's way in; the rest of the tile is a pointer target for it.
 */
export function AppIconPicker(): ReactNode {
  const current = useAppIconQuery()
  const setIcon = useAppIconSetMutation()
  const available = desktopBridge() !== null
  const selected = setIcon.isPending ? setIcon.variables : (current.data ?? DEFAULT_APP_ICON)
  const choose = (value: string): void => {
    // Looked up rather than cast, so only a design this build ships can be sent to main.
    const option = APP_ICON_OPTIONS.find((candidate) => candidate.id === value)
    if (option !== undefined && option.id !== selected) setIcon.mutate(option.id)
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <RadioGroup
        aria-label="App icon"
        data-testid="app-icon-picker"
        value={selected}
        onValueChange={choose}
        disabled={!available}
        className="grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]"
      >
        {APP_ICON_OPTIONS.map((option) => (
          <ChoiceTile
            key={option.id}
            onClick={(event) => {
              // A click on the radio (or the one Radix sends it on Space and the arrow keys) has
              // already chosen through `onValueChange`; only the rest of the tile chooses here.
              if (event.target instanceof Element && event.target.closest('[role="radio"]')) return
              if (available) choose(option.id)
            }}
            className="group items-center gap-1.5 px-2 pt-2 pb-2.5 text-center has-[[data-slot=radio-group-item]:disabled]:opacity-50"
          >
            <RadioGroupItem
              value={option.id}
              aria-label={`${option.label}: ${option.description}`}
              data-testid={`app-icon-option-${option.id}`}
              // The corner of a small tile: pulled in from ChoiceTile's default inset.
              className="top-1.5! right-1.5!"
            />
            <img
              src={option.preview}
              alt=""
              draggable={false}
              className="size-16 transition-transform duration-150 group-active:scale-97"
            />
            <span className="text-ui-xs font-medium text-foreground">{option.label}</span>
          </ChoiceTile>
        ))}
      </RadioGroup>
      {setIcon.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {setIcon.error.message}
        </p>
      ) : null}
    </div>
  )
}
