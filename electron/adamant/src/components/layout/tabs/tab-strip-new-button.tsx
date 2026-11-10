// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-strip-new-button.tsx (MIT).
// Traycer's "+" opens a new draft task; a heal starts from the start page, so Adamant's goes Home.
import { useColumnOverlayPlacement } from '@/components/layout/column-edge-context'
import { Plus } from 'lucide-react'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'

const NEW_TAB_LABEL = 'Start a heal'

interface TabStripNewButtonProps {
  readonly onNewTab: () => void
}

export function TabStripNewButton(props: TabStripNewButtonProps): React.ReactNode {
  const placement = useColumnOverlayPlacement('top')
  const { onNewTab } = props

  return (
    <TooltipWrapper
      label={NEW_TAB_LABEL}
      side={placement?.side ?? 'top'}
      sideOffset={undefined}
      align={placement?.align}
    >
      <button
        type="button"
        data-testid="tab-new"
        aria-label={NEW_TAB_LABEL}
        onClick={onNewTab}
        className="group/new flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 active:press-scrim [-webkit-app-region:no-drag]"
      >
        {/* A quarter turn on hover: the one flourish, and it is a transform. */}
        <Plus className="size-4 transition-transform duration-150 ease-spring group-hover/new:rotate-90 motion-reduce:transition-none" />
      </button>
    </TooltipWrapper>
  )
}
