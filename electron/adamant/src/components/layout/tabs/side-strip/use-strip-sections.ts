// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/use-strip-sections.ts
// (MIT). Traycer reads a task's indicator, live agents and prompts off the notification feeds
// and the activity plane; a heal's all come from its run status: the strip's indicator scope,
// the heal directory and the strip's one needs-you read.
import { useContext, useMemo } from 'react'
import {
  NotificationIndicatorsContext,
  selectNotificationIndicatorState,
} from '@/components/notifications/notification-indicator-context'
import { healActivity } from '@/hooks/heals/use-heal-activity'
import { useHealDirectoryStore } from '@/stores/heals/heal-directory-store'
import { type NeedsYouItem } from '@/stores/notifications/needs-you-items'
import { NO_LIVE_AGENTS, sideTabLiveAgentsOf } from './side-tab-live-agents'
import { stripItemTabsOf, type StripItemsSource } from './strip-item-tabs'
import { StripNeedsYouContext } from './strip-needs-you-context'
import {
  groupEntriesBySection,
  moreUrgentSection,
  promptEntriesOf,
  stripTaskRowOf,
  type StripSectionGroup,
  type StripTabEntry,
} from './strip-sections'

const NO_ITEMS: ReadonlyArray<NeedsYouItem> = []

/**
 * The strip's entries grouped into the Activity view's sections, in the order
 * Needs you, Working, Idle; a section with nothing in it is left out. Inside a
 * section the entries keep the user's tab order, a split pair is one entry in
 * the section of its more urgent half, and a heal that is waiting on the
 * person but has no tab in the strip follows the strip's own entries in Needs
 * you. Read it under the strip's `StripNeedsYouScope` and
 * `TabStripIndicatorScope`.
 *
 * A heal's section comes from the indicator its row draws, so a row that shows
 * the review dot is in Needs you. A tab that is not a heal (a repository,
 * History, Settings) has nothing live and nothing unread, so it is idle.
 */
export function useStripSections(controller: StripItemsSource): ReadonlyArray<StripSectionGroup> {
  const { headerItemIds, layoutItems, groups, customizations, tabs } = controller
  const { byRun, rowless } = useContext(StripNeedsYouContext)
  const indicators = useContext(NotificationIndicatorsContext)
  const heals = useHealDirectoryStore((state) => state.heals)
  const stripItems = useMemo(
    () => stripItemTabsOf({ headerItemIds, layoutItems, groups, customizations, tabs }),
    [headerItemIds, layoutItems, groups, customizations, tabs],
  )
  return useMemo(() => {
    const entries = stripItems.map((item): StripTabEntry => {
      const members = item.tabs.map((tab) => {
        const runId = tab.kind === 'heal' ? tab.runId : null
        return {
          tab,
          row: stripTaskRowOf({
            indicator: selectNotificationIndicatorState(indicators, runId),
            agents:
              runId === null
                ? NO_LIVE_AGENTS
                : sideTabLiveAgentsOf(healActivity(heals[runId] ?? null)),
            needsYou: runId === null ? NO_ITEMS : (byRun.get(runId) ?? NO_ITEMS),
          }),
        }
      })
      return {
        kind: 'tabs',
        itemId: item.itemId,
        stripIndex: item.stripIndex,
        section: members.map((member) => member.row.section).reduce(moreUrgentSection),
        group: item.group,
        members,
      }
    })
    return groupEntriesBySection([...entries, ...promptEntriesOf(rowless)])
  }, [stripItems, indicators, heals, byRun, rowless])
}
