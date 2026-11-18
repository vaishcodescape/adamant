import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, Paintbrush } from 'lucide-react'
import { AccountButton } from '@/components/auth/account-button'
import { HistoryButton } from '@/components/layout/header/history-button'
import { NO_DRAG_STYLE } from '@/components/layout/header/title-bar-drag'
import { NotificationsBell } from '@/components/notifications/notifications-popover'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { SweepWorktreesDialog } from '@/components/worktree/sweep-worktrees-dialog'
import { useOnboardingStore } from '@/stores/onboarding/onboarding-store'

/** The CSS variable a page's top row reads to keep its own controls clear of the corner. */
const CORNER_WIDTH_VAR = '--window-corner-width'

/**
 * Right padding for a page's top row (`h-11`) while the corner sits over its right end: the
 * corner's width, measured, plus the row's own `px-4`. Zero width where no corner is drawn.
 */
export const WINDOW_CORNER_RESERVE_CLASS = 'pr-[calc(var(--window-corner-width,0px)+1rem)]'

/**
 * The window's corner controls, in one order wherever they are drawn: History, Clean up
 * worktrees, the notification centre, and the account.
 */
export function WindowCornerActions(props: { readonly navDisabled: boolean }): ReactNode {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {props.navDisabled ? null : (
        <>
          <HistoryButton />
          <CleanUpWorktreesButton />
          <NotificationsBell />
        </>
      )}
      <AccountButton form="avatar" />
    </div>
  )
}

/**
 * The corner over a page's top-right, for windows with no header row (a side tab strip). It
 * publishes its width on the column it sits in, so the top rows of the pages under it can
 * reserve the room (`WINDOW_CORNER_RESERVE_CLASS`).
 */
export function WindowCorner(): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null)
  const setTutorialOpen = useOnboardingStore((state) => state.setOpen)
  useLayoutEffect(() => {
    const node = ref.current
    const column = node?.parentElement
    if (node === null || column === null || column === undefined) return
    const publish = () => column.style.setProperty(CORNER_WIDTH_VAR, `${node.offsetWidth}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(node)
    return () => {
      observer.disconnect()
      column.style.removeProperty(CORNER_WIDTH_VAR)
    }
  }, [])
  return (
    <div
      ref={ref}
      data-testid="window-corner"
      className="absolute top-0 right-0 z-30 flex h-11 items-center pr-3"
      style={NO_DRAG_STYLE}
    >
      <WindowCornerActions navDisabled={false} />
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        data-tour="tutorial"
        aria-label="Open tutorial"
        title="Open tutorial"
        onClick={() => setTutorialOpen(true)}
        className="absolute top-190 right-3"
      >
        <BookOpen className="size-4" />
      </Button>
    </div>
  )
}

/** Opens the sweep: the worktrees Adamant made that are safe to remove, across every folder. */
function CleanUpWorktreesButton(): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <>
      <TooltipWrapper label="Clean up worktrees" side="bottom" sideOffset={6} align={undefined}>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          data-layout-passive
          aria-label="Clean up worktrees"
          aria-haspopup="dialog"
          data-testid="clean-up-worktrees-button"
          onClick={() => setOpen(true)}
        >
          <Paintbrush className="size-4" />
        </Button>
      </TooltipWrapper>
      <SweepWorktreesDialog open={open} onOpenChange={setOpen} />
    </>
  )
}
