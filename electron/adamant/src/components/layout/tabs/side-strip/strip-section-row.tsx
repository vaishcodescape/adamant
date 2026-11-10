// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/strip-section-row.tsx
// (MIT). A heal nests no agent rows under it and has no split half, pending fork or generating
// title, so a row's status is its section's alone.
import { type ReactNode } from 'react'
import { type HealActivityStatus } from '@/hooks/heals/use-heal-activity'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'
import { type SideTabLiveAgents } from './agent-meter'
import { type SideRowSection, type SideTabRowStatus } from './side-tab-row'
import { sideTabStatusOf } from './side-tab-status'
import { SideTabStatusGlyph } from './side-tab-status-glyph'
import { NeedsYouDetail, SectionTime } from './strip-section-detail'
import { type NeedsYouRow, type StripTaskRow } from './strip-sections'

/**
 * How a section styles a row: a Needs you row is a two-line row with a bold
 * title, a Working row one line of normal weight, an Idle row one line of
 * muted text.
 */
export function sectionStyleOf(row: StripTaskRow): SideRowSection {
  switch (row.section) {
    case 'needs-you':
      return { title: 'strong', detail: <NeedsYouDetail row={row} /> }
    case 'working':
      return { title: 'normal', detail: null }
    case 'idle':
      return { title: 'muted', detail: null }
  }
}

/** The row when it is a two-line one (Needs you), else `null`. */
export function twoLineRowOf(row: StripTaskRow | null): NeedsYouRow | null {
  return row?.section === 'needs-you' ? row : null
}

/**
 * The trailing status of a two-line row: the time since the review was asked
 * for or the run failed. It stays when the row is hovered, and the close joins
 * after it. `null` when there is nothing to show (a Needs you row whose item is
 * not loaded has no wait).
 */
export function twoLineStatusOf(row: NeedsYouRow): SideTabRowStatus | null {
  if (row.createdAt === null) return null
  return {
    yieldsToClose: false,
    node: (
      <span className="flex items-center gap-1.5">
        <SectionTime
          since={row.createdAt}
          needsYou={row.reason !== 'failed'}
          className={undefined}
        />
      </span>
    ),
  }
}

/**
 * A heal row's one trailing status. In the Activity view (`row` set) a Needs
 * you row says what a chip would on its second line, so its trailing edge is
 * the time; a Working or Idle row draws the meter or the glyph, and the meter
 * yields to the close as a glyph does. The Layered view (`row` null) draws the
 * chip, meter or glyph of the flush-title row.
 */
export function taskStatusOf(input: {
  readonly row: StripTaskRow | null
  readonly tabId: string
  readonly indicator: NotificationIndicatorState
  readonly agents: SideTabLiveAgents
  readonly activityStatus: HealActivityStatus
}): SideTabRowStatus | null {
  const { row, tabId, indicator } = input
  const glyph: ReactNode = (
    <SideTabStatusGlyph
      tabId={tabId}
      indicatorState={indicator}
      activityStatus={input.activityStatus}
      titleGenerating={false}
    />
  )
  const twoLine = twoLineRowOf(row)
  if (twoLine !== null) return twoLineStatusOf(twoLine)
  return sideTabStatusOf({
    indicator,
    agents: input.agents,
    meterYields: row !== null,
    glyph,
  })
}
