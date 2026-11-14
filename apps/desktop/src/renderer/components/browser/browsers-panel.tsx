import { type ReactNode } from 'react'
import { Globe, Plus, RotateCw, TriangleAlert, X } from 'lucide-react'
import { BROWSER_TAB_LIMIT, type BrowserTab } from '@adamant/desktop-contract'
import {
  browserTabSecondary,
  browserTabStateLabel,
  browserTabTitle,
} from '@/components/browser/browser-tab-display'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import {
  browserAvailable,
  useBrowserTabClose,
  useBrowserTabCreate,
  useBrowserTabs,
} from '@/hooks/api/use-browser-tabs'
import { cn } from '@/lib/utils'

interface BrowsersPanelProps {
  /** The tab the workspace has in front, or null when it shows none. */
  readonly activeTabId: string | null
  /** Asked to show a tab: a row was chosen, or a new tab was just opened here. */
  readonly onOpen: (tabId: string) => void
}

const NOTE_CLASS = 'px-2 py-1.5 text-ui-xs text-muted-foreground'

/**
 * The sidebar's list of this window's browser tabs: what each is on, whether it is loading, a
 * way to open another and a way to close each. It fills the column it is given.
 */
export function BrowsersPanel(props: BrowsersPanelProps): ReactNode {
  const { onOpen } = props
  const tabs = useBrowserTabs()
  const create = useBrowserTabCreate()
  const available = browserAvailable()
  const list = tabs.data
  const full = list !== undefined && list.length >= BROWSER_TAB_LIMIT
  const openNew = (): void => {
    create.mutate(null, { onSuccess: (tab) => onOpen(tab.id) })
  }

  return (
    <section
      aria-label="Browsers"
      data-testid="browsers-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <div className="@container flex h-9 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Globe
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground/80 @max-[14rem]:hidden"
          />
          <p className="truncate text-ui-xs font-medium tracking-wide text-muted-foreground uppercase">
            Browsers
          </p>
        </div>
        <TooltipWrapper label="New browser tab" side="top" sideOffset={4} align="end">
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="New browser tab"
            data-testid="browsers-panel-new"
            disabled={!available || full || create.isPending}
            onClick={openNew}
          >
            <Plus className="size-4" aria-hidden />
          </Button>
        </TooltipWrapper>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2">
        {!available ? (
          <p className={NOTE_CLASS}>Browser tabs are available in the desktop app.</p>
        ) : list === undefined ? (
          tabs.isError ? (
            <div
              role="status"
              className="flex items-center gap-2 px-2 py-2 text-ui-xs text-muted-foreground"
            >
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">Browser tabs could not be loaded.</span>
              <Button type="button" variant="outline" size="xs" onClick={() => void tabs.refetch()}>
                <RotateCw className="size-3.5" aria-hidden />
                Retry
              </Button>
            </div>
          ) : (
            <div
              role="status"
              className="flex items-center gap-2 px-2 py-1.5 text-ui-sm text-muted-foreground"
            >
              <AgentSpinningDots
                className="shrink-0"
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
              <span>Loading browser tabs</span>
            </div>
          )
        ) : list.length === 0 ? (
          <div
            data-testid="browsers-panel-empty"
            className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center text-muted-foreground"
          >
            <Globe className="size-8 text-muted-foreground/45" aria-hidden />
            <p className="text-ui-sm">No browser tabs yet.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={create.isPending}
              onClick={openNew}
            >
              New browser tab
            </Button>
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {list.map((tab) => (
              <BrowserTabRow
                key={tab.id}
                tab={tab}
                active={tab.id === props.activeTabId}
                onOpen={onOpen}
              />
            ))}
          </ul>
        )}
        {create.isError ? (
          <p role="alert" className={cn(NOTE_CLASS, 'text-destructive')}>
            {create.error.message}
          </p>
        ) : full ? (
          <p className={NOTE_CLASS}>
            {BROWSER_TAB_LIMIT} tabs are open. Close one to open another.
          </p>
        ) : null}
      </div>
    </section>
  )
}

function BrowserTabRow(props: {
  readonly tab: BrowserTab
  readonly active: boolean
  readonly onOpen: (tabId: string) => void
}): ReactNode {
  const { tab, active } = props
  const close = useBrowserTabClose()
  const title = browserTabTitle(tab)
  const secondary = browserTabSecondary(tab)
  const state = browserTabStateLabel(tab)
  const closing = close.isPending
  const failed = tab.view === 'failed' || tab.view === 'crashed'
  return (
    <li>
      <div
        data-active={active}
        data-testid={`browsers-panel-row-${tab.id}`}
        className={cn(
          'group/browser-row relative grid h-8 min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center rounded-md transition-colors duration-100 motion-reduce:transition-none',
          active
            ? 'bg-foreground/8 text-foreground'
            : 'text-foreground/75 hover:bg-foreground/5 hover:text-foreground',
          closing && 'opacity-60',
        )}
      >
        {/* The address is a native `title`, not the app's tooltip: a tooltip drawn in the DOM
            would reach over the page beside this list and make its pane swap to a still. */}
        <button
          type="button"
          title={tab.url === '' ? undefined : tab.url}
          aria-label={[title, secondary, state].filter(Boolean).join(', ')}
          aria-current={active ? 'true' : undefined}
          className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 pr-1 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => props.onOpen(tab.id)}
        >
          <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden whitespace-nowrap">
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {secondary === null ? null : (
              <span className="max-w-[42%] min-w-0 shrink truncate text-ui-xs font-normal text-muted-foreground">
                {secondary}
              </span>
            )}
          </span>
        </button>
        <span className="flex size-6 items-center justify-center justify-self-center">
          {failed ? (
            <TriangleAlert className="size-3.5 text-destructive" aria-hidden />
          ) : tab.loading ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </span>
        <Button
          type="button"
          variant="muted-destructive"
          size="icon-xs"
          disabled={closing}
          aria-label={`Close ${title}`}
          data-testid={`browsers-panel-close-${tab.id}`}
          className={cn(
            'pointer-events-none size-6 cursor-pointer justify-self-center opacity-0 transition-opacity duration-100 motion-reduce:transition-none',
            'group-focus-within/browser-row:pointer-events-auto group-focus-within/browser-row:opacity-100',
            'group-hover/browser-row:pointer-events-auto group-hover/browser-row:opacity-100',
            'group-data-[active=true]/browser-row:pointer-events-auto group-data-[active=true]/browser-row:opacity-100',
          )}
          onClick={() => close.mutate(tab.id)}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
    </li>
  )
}
