import { type ReactNode } from 'react'
import { Globe } from 'lucide-react'
import { type BrowserTab } from '@adamant/desktop-contract'
import { browserTabHost } from '@/components/browser/browser-tab-display'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'

const NOTICE_CLASS =
  'absolute inset-0 z-20 flex min-h-0 flex-col items-center justify-center gap-3 px-4 text-center'
const DETAIL_CLASS = 'max-w-[min(90vw,32rem)] text-ui-sm text-muted-foreground'

/** A notice that fills a browser pane when there is no tab to show in it at all. */
export function BrowserPaneNotice(props: {
  readonly testId: string
  readonly title: string
  readonly detail: string | null
  readonly children: ReactNode
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      className="relative flex h-full min-h-0 w-full flex-1 flex-col bg-canvas text-canvas-foreground"
    >
      <div className={NOTICE_CLASS}>
        <div className="text-ui-base font-medium">{props.title}</div>
        {props.detail === null ? null : <p className={DETAIL_CLASS}>{props.detail}</p>}
        {props.children}
      </div>
    </div>
  )
}

/**
 * What the page area shows when main has no page to draw over it: a new tab, the first load of
 * one, a load that failed, or a page whose process ended. With a page there is nothing to show
 * here, because the page itself is drawn on top.
 */
export function BrowserStatus(props: {
  readonly tab: BrowserTab
  readonly onReload: () => void
}): ReactNode {
  const { tab } = props
  if (tab.view === 'page') return null

  if (tab.loading) {
    const host = browserTabHost(tab.url)
    return (
      <div role="status" aria-busy data-testid="browser-loading" className={NOTICE_CLASS}>
        <AgentSpinningDots className="shrink-0" testId={undefined} variant={undefined} />
        <div className="text-ui-base font-medium">Loading</div>
        {host === null ? null : <p className={DETAIL_CLASS}>{host}</p>}
      </div>
    )
  }

  if (tab.view === 'failed') {
    return (
      <div role="alert" data-testid="browser-failed" className={NOTICE_CLASS}>
        <div className="text-ui-base font-medium">This page did not load</div>
        <p className={DETAIL_CLASS}>{tab.error ?? 'The page could not be loaded.'}</p>
        <Button type="button" size="sm" variant="outline" onClick={props.onReload}>
          Retry
        </Button>
      </div>
    )
  }

  if (tab.view === 'crashed') {
    return (
      <div role="alert" data-testid="browser-crashed" className={NOTICE_CLASS}>
        <div className="text-ui-base font-medium">This page stopped working</div>
        <p className={DETAIL_CLASS}>
          The page ran out of memory or hit a fault. Nothing else in Adamant was affected.
        </p>
        <Button type="button" size="sm" variant="outline" onClick={props.onReload}>
          Reload
        </Button>
      </div>
    )
  }

  return (
    <div data-testid="browser-empty" className={NOTICE_CLASS}>
      <Globe aria-hidden className="size-8 text-muted-foreground/45" />
      <div className="text-ui-base font-medium">Enter an address above</div>
      <p className={DETAIL_CLASS}>
        A pull request, a CI run, or a local server such as localhost:3000.
      </p>
    </div>
  )
}
