import { type ReactNode } from 'react'
import { type BrowserTab } from '@adamant/desktop-contract'
import { BrowserPaneNotice, BrowserStatus } from '@/components/browser/browser-status'
import { BrowserToolbar } from '@/components/browser/browser-toolbar'
import { useBrowserViewPlacement } from '@/components/browser/use-browser-view-placement'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  browserAvailable,
  useBrowserTabCommand,
  useBrowserTabs,
} from '@/hooks/api/use-browser-tabs'
import { bridgeMessage } from '@/lib/api/data-client'

/**
 * One browser tab in a pane: its toolbar, and the area its page is drawn in. The page is not in
 * this document. Main draws it in a view of its own over the page area, and the pane only tells
 * main where that area is; while the page has to be hidden, a still of it stands in.
 */
export function BrowserPane(props: { readonly tabId: string }): ReactNode {
  const tabs = useBrowserTabs()

  if (!browserAvailable()) {
    return (
      <BrowserPaneNotice
        testId="browser-unavailable"
        title="The browser runs in the desktop app"
        detail="Open Adamant's desktop app to look at a page beside your work."
      >
        {null}
      </BrowserPaneNotice>
    )
  }
  // A list main has pushed since stays usable even if the first read of it failed.
  if (tabs.data === undefined) {
    if (!tabs.isError) {
      return (
        <BrowserPaneNotice testId="browser-pane-loading" title="Opening the tab" detail={null}>
          <AgentSpinningDots className="shrink-0" testId={undefined} variant={undefined} />
        </BrowserPaneNotice>
      )
    }
    return (
      <BrowserPaneNotice
        testId="browser-pane-error"
        title="Browser tabs could not be loaded"
        detail={bridgeMessage(tabs.error, 'The desktop app did not answer.')}
      >
        <Button type="button" size="sm" variant="outline" onClick={() => void tabs.refetch()}>
          Retry
        </Button>
      </BrowserPaneNotice>
    )
  }
  const tab = tabs.data.find((entry) => entry.id === props.tabId)
  if (tab === undefined) {
    return (
      <BrowserPaneNotice
        testId="browser-tab-closed"
        title="This browser tab is closed"
        detail="Open a new tab from the Browsers panel."
      >
        {null}
      </BrowserPaneNotice>
    )
  }

  return (
    <div
      data-testid="browser-pane"
      data-tab-id={tab.id}
      className="flex h-full min-h-0 w-full flex-1 flex-col bg-canvas text-canvas-foreground"
    >
      {/* Keyed, so a pane given another tab starts without the last tab's draft or still. */}
      <BrowserToolbar key={`toolbar-${tab.id}`} tab={tab} />
      <BrowserPageArea key={`page-${tab.id}`} tab={tab} />
    </div>
  )
}

function BrowserPageArea(props: { readonly tab: BrowserTab }): ReactNode {
  const { tab } = props
  const hasPage = tab.view === 'page'
  const { setArea, still } = useBrowserViewPlacement(tab.id, hasPage)
  const command = useBrowserTabCommand()
  return (
    <div
      ref={setArea}
      data-testid="browser-page-area"
      data-view={tab.view}
      className="relative min-h-0 flex-1 overflow-hidden bg-background"
    >
      {still !== null && hasPage ? (
        <img
          src={still}
          alt=""
          aria-hidden
          draggable={false}
          decoding="sync"
          data-testid="browser-still"
          className="pointer-events-none absolute inset-0 h-full w-full select-none"
        />
      ) : null}
      <BrowserStatus tab={tab} onReload={() => command(tab.id, 'reload')} />
    </div>
  )
}
