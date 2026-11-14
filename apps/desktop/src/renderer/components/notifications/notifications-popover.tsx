import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Bell, CheckCheck } from 'lucide-react'
import {
  APPROVAL_TONE,
  DONE_TONE,
  TERMINAL_FAILURE_TONE,
  type IndicatorTone,
} from '@/components/notifications/notification-indicator-tones'
import { StatusGlyph } from '@/components/notifications/status-glyph'
import { UnreadCountBadge } from '@/components/notifications/unread-count-badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useHealReadStore } from '@/hooks/heals/use-heal-activity'
import { type HealNotificationKind } from '@/lib/notifications/heal-notifications'
import {
  notificationFeed,
  type NotificationFeed,
  type NotificationFeedItem,
} from '@/lib/notifications/notification-feed'
import { formatRelativeTimestamp, useSampledNow } from '@/lib/relative-time'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { cn } from '@/lib/utils'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'

const KIND_TONE: Readonly<Record<HealNotificationKind, IndicatorTone>> = {
  review: APPROVAL_TONE,
  failed: TERMINAL_FAILURE_TONE,
  merged: DONE_TONE,
}

function useNotificationFeed(): NotificationFeed {
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const seenAt = useHealReadStore((state) => state.seenAt)
  return useMemo(() => notificationFeed(order, heals, seenAt), [order, heals, seenAt])
}

/**
 * The bell and the notification centre it opens: what the heals did that the person hears
 * about, the same states the operating-system notifications announce. Needs attention holds the
 * reviews waiting and the failures not yet looked at; Recent holds the rest. A row opens its heal.
 */
export function NotificationsBell(): ReactNode {
  const [open, setOpen] = useState(false)
  const feed = useNotificationFeed()
  const label =
    feed.unreadCount === 0 ? 'Notifications' : `Notifications, ${feed.unreadCount} unread`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <TooltipWrapper label="Notifications" side="bottom" sideOffset={6} align={undefined}>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            data-layout-passive
            aria-label={label}
            data-testid="notifications-bell"
            className="relative"
          >
            <Bell className="size-4" />
            <UnreadCountBadge
              count={feed.unreadCount}
              size="xs"
              testId="notifications-bell-count"
              corner="pointer-events-none absolute -top-1 -right-1 h-3.5 min-w-3.5 px-1"
              noun="unread"
            />
          </Button>
        </TooltipWrapper>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        layout="panel"
        className="w-[min(24rem,calc(100vw-1.5rem))] max-h-[min(32rem,var(--radix-popover-content-available-height))]"
        data-testid="notifications-popover"
      >
        <NotificationsPanel feed={feed} onOpened={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

function NotificationsPanel(props: {
  readonly feed: NotificationFeed
  readonly onOpened: () => void
}): ReactNode {
  const { feed } = props
  const now = useSampledNow()
  const markSeen = useHealReadStore((state) => state.markSeen)
  const navigate = useNavigate()
  const openHeal = (runId: string): void => {
    markSeen(runId)
    navigateToTabIntent(navigate, healTabIntent(runId), undefined)
    props.onOpened()
  }
  const empty = feed.needsAttention.length === 0 && feed.recent.length === 0
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 pr-1.5 pl-3">
        <h2 className="text-ui-sm font-medium">Notifications</h2>
        <UnreadCountBadge
          count={feed.unreadCount}
          size="xs"
          testId="notifications-unread-count"
          corner={null}
          noun="unread"
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto text-muted-foreground"
          disabled={feed.markableRunIds.length === 0}
          onClick={() => {
            for (const runId of feed.markableRunIds) markSeen(runId)
          }}
          data-testid="notifications-mark-all-read"
        >
          <CheckCheck className="size-3.5" />
          Mark all read
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {empty ? (
          <p className="px-3 py-6 text-center text-ui-xs text-muted-foreground">
            Nothing yet. A pull request waiting for you, a heal that fails and a merge all land
            here.
          </p>
        ) : (
          <>
            <NotificationSection
              title="Needs attention"
              items={feed.needsAttention}
              now={now}
              onOpen={openHeal}
            />
            <NotificationSection title="Recent" items={feed.recent} now={now} onOpen={openHeal} />
          </>
        )}
      </div>
    </>
  )
}

function NotificationSection(props: {
  readonly title: string
  readonly items: ReadonlyArray<NotificationFeedItem>
  readonly now: number
  readonly onOpen: (runId: string) => void
}): ReactNode {
  if (props.items.length === 0) return null
  return (
    <section aria-label={props.title} className="pb-1">
      <h3 className="px-3 pt-2 pb-1 text-overline font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {props.title}
      </h3>
      <ul>
        {props.items.map((item) => (
          <li key={item.runId}>
            <NotificationRow item={item} now={props.now} onOpen={props.onOpen} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function NotificationRow(props: {
  readonly item: NotificationFeedItem
  readonly now: number
  readonly onOpen: (runId: string) => void
}): ReactNode {
  const { item } = props
  return (
    <button
      type="button"
      onClick={() => props.onOpen(item.runId)}
      data-testid={`notification-row-${item.runId}`}
      data-unread={item.unread}
      className="flex w-full items-start gap-2.5 px-3 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5"
    >
      <StatusGlyph
        status={KIND_TONE[item.kind]}
        className="mt-0.5 size-4"
        testId={undefined}
        label={null}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-ui-sm',
            item.unread ? 'font-medium text-foreground' : 'text-muted-foreground',
          )}
        >
          {item.heading}
        </span>
        <span className="truncate text-ui-xs text-muted-foreground">{item.healTitle}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
        <span className="text-ui-xs text-muted-foreground tabular-nums">
          {Number.isNaN(item.at) ? '' : formatRelativeTimestamp(item.at, props.now)}
        </span>
        {item.unread ? (
          <span aria-label="Unread" role="img" className="size-1.5 rounded-full bg-primary" />
        ) : (
          <span aria-hidden className="size-1.5" />
        )}
      </span>
    </button>
  )
}
