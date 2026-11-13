import { healAttention } from '@/hooks/heals/use-heal-activity'
import {
  healNotificationKind,
  type HealNotificationKind,
} from '@/lib/notifications/heal-notifications'
import { type HealEntry } from '@/stores/heals/heal-directory-store'

/**
 * The notification centre's rows: one per heal in a state the person hears about, the same
 * states the operating-system notifications announce (`healNotificationKind`). Pure, so the
 * sections and the unread count can be tested without a window.
 */

export interface NotificationFeedItem {
  readonly runId: string
  readonly kind: HealNotificationKind
  /** What happened: "Pull request needs review". */
  readonly heading: string
  /** The heal's title, "repo · short sha". */
  readonly healTitle: string
  /** When the heal reached the state, in ms. */
  readonly at: number
  /** Not looked at since it got here; a review waits until it is answered. */
  readonly unread: boolean
}

export interface NotificationFeed {
  /** Reviews waiting, and failures not yet looked at, newest first. */
  readonly needsAttention: ReadonlyArray<NotificationFeedItem>
  /** Everything else that ended, newest first, at most `RECENT_LIMIT`. */
  readonly recent: ReadonlyArray<NotificationFeedItem>
  /** The bell's count: every unread row in either section. */
  readonly unreadCount: number
  /** The rows "Mark all read" can clear: a review is cleared by answering it, not by a mark. */
  readonly markableRunIds: ReadonlyArray<string>
}

export const RECENT_LIMIT = 20

function heading(entry: HealEntry, kind: HealNotificationKind): string {
  switch (kind) {
    case 'review':
      return 'Pull request needs review'
    case 'failed':
      return entry.status === 'aborted' ? 'Heal aborted' : 'Heal failed'
    case 'merged':
      return 'Pull request merged'
  }
}

export function notificationFeed(
  order: ReadonlyArray<string>,
  heals: Readonly<Record<string, HealEntry>>,
  seenAt: Readonly<Record<string, string>>,
): NotificationFeed {
  const items = order.flatMap((runId): NotificationFeedItem[] => {
    const entry = heals[runId]
    if (entry === undefined) return []
    const kind = healNotificationKind(entry.status)
    if (kind === null) return []
    return [
      {
        runId,
        kind,
        heading: heading(entry, kind),
        healTitle: entry.title,
        at: Date.parse(entry.updatedAt),
        unread: healAttention(entry, seenAt[runId]) !== null,
      },
    ]
  })
  // The directory orders by run; the feed orders by when each run got where it is.
  const newestFirst = [...items].sort((a, b) => b.at - a.at)
  const needsAttention = newestFirst.filter(
    (item) => item.kind === 'review' || (item.kind === 'failed' && item.unread),
  )
  const recent = newestFirst.filter((item) => !needsAttention.includes(item)).slice(0, RECENT_LIMIT)
  const shown = [...needsAttention, ...recent]
  return {
    needsAttention,
    recent,
    unreadCount: shown.filter((item) => item.unread).length,
    markableRunIds: shown
      .filter((item) => item.unread && item.kind !== 'review')
      .map((item) => item.runId),
  }
}
