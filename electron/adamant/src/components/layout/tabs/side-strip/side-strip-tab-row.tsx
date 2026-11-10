// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/side-strip-tab-row.tsx
// (MIT). Sample-workspace tabs, epic agent groups and split-pair previews are dropped. A row is
// a heal, a repository, or a system tab.
import { type ReactNode } from 'react'
import { LeaderDigitBadge } from '@/components/ui/leader-digit-badge'
import { leaderDigitFor } from '@/components/ui/leader-digit-shortcuts'
import { useHealActivityStatus } from '@/hooks/heals/use-heal-activity'
import { StripTabContextMenu, StripTabTitleInput } from '../strip-tab-item-parts'
import { TabLeadingIcon } from '../tab-leading-icon'
import { type StripTabItem, type StripTabItemInput } from '../use-strip-tab-item'
import { railBadgeOf, type RailBadgeKind } from './rail-badge-kind'
import { type DropIndicator } from './side-strip-item-input'
import { SIDE_TAB_TITLE_INPUT_CLASS } from './side-strip-tokens'
import { RailSectionCard } from './strip-section-detail'
import { sectionStyleOf, taskStatusOf, twoLineRowOf } from './strip-section-row'
import { type StripTaskRow } from './strip-sections'
import { SideTabRow, type SideTabRowShape, type SideTabRowVariant } from './side-tab-row'
import { SideTabHoverCardBody } from './side-tab-hover-card'
import { joinedAttribute, type SheetJoin } from './side-tab-join'
import { sideTabTileOf, sideTabTitleIconOf } from '../tab-identity'
import { useSideTabLiveAgents } from './side-tab-live-agents'
import { type SideTabLiveAgents } from './agent-meter'

/**
 * One tab's row over its `useStripTabItem` result, inside the tab's own menu.
 */
export function SideStripTabRow(props: {
  readonly item: Omit<StripTabItem, 'rootRef'>
  readonly rootRef: (node: HTMLDivElement | null) => void
  readonly input: StripTabItemInput
  readonly variant: SideTabRowVariant
  readonly shape: SideTabRowShape
  readonly inBlock: boolean
  readonly dropIndicator: DropIndicator
  readonly joined: SheetJoin | null
  readonly section: StripTaskRow | null
}): ReactNode {
  const { item, input, rootRef } = props
  const { tab, isActive } = input
  const runId = tab.kind === 'heal' ? tab.runId : null
  const activityStatus = useHealActivityStatus(runId)
  const agents = useSideTabLiveAgents(runId)
  const badge = railBadgeOf(item.indicatorState)
  const row = props.section
  const section = row === null ? null : sectionStyleOf(row)
  const status = taskStatusOf({
    row,
    tabId: tab.id,
    indicator: item.indicatorState,
    agents,
    activityStatus,
  })
  const leading = (
    <TabLeadingIcon
      icon={tab.icon}
      identity={null}
      titleGenerationPending={false}
      activityStatus={activityStatus}
      indicatorState={item.indicatorState}
      tabId={tab.id}
    />
  )
  return (
    <StripTabContextMenu item={item} input={input}>
      <div className="contents">
        <SideTabRow
          frame={{
            ...item.dragListeners,
            ...item.rootProps,
            ...joinedAttribute(props.joined),
            ref: rootRef,
            className: 'cursor-pointer [-webkit-app-region:no-drag]',
          }}
          variant={props.variant}
          shape={props.shape}
          active={isActive}
          session={null}
          tint={item.appearance?.color ?? null}
          inBlock={props.inBlock}
          titleIcon={sideTabTitleIconOf({
            appearance: item.appearance,
            icon: tab.icon,
          })}
          tile={sideTabTileOf({
            appearance: item.appearance,
            title: item.displayTab.name,
            titleGenerating: false,
            fallback: leading,
          })}
          badge={badge}
          agents={agents}
          status={status}
          section={section}
          disclosure={null}
          title={
            item.rename.isEditing ? (
              <StripTabTitleInput item={item} tab={tab} className={SIDE_TAB_TITLE_INPUT_CLASS} />
            ) : (
              item.displayName
            )
          }
          hoverCardBody={fullCardOf({
            title: item.displayName,
            variant: props.variant,
            row,
            badge,
            agents,
          })}
          hoverCardOnOverflow={false}
          leaderBadge={
            item.leaderBadge === null ? null : (
              <LeaderDigitBadge
                digit={leaderDigitFor(item.leaderBadge.index)}
                modifier={item.leaderBadge.modifier}
                ariaLabel={item.leaderBadge.hint}
                testId={`tab-digit-${leaderDigitFor(item.leaderBadge.index)}`}
                className={undefined}
              />
            )
          }
          close={{
            label: `Close ${item.displayName}`,
            testId: `tab-close-${tab.kind}-${tab.id}`,
            disabled: !item.canClose,
            onClose: item.close,
          }}
          dropIndicator={props.dropIndicator}
          pairPreview={null}
          dragSource={item.isDragging}
        />
      </div>
    </StripTabContextMenu>
  )
}

function fullCardOf(input: {
  readonly title: string
  readonly variant: SideTabRowVariant
  readonly row: StripTaskRow | null
  readonly badge: RailBadgeKind | null
  readonly agents: SideTabLiveAgents
}): ReactNode {
  const railRow = input.variant === 'collapsed' ? twoLineRowOf(input.row) : null
  if (railRow !== null) return <RailSectionCard title={input.title} row={railRow} />
  return <SideTabHoverCardBody title={input.title} badge={input.badge} agents={input.agents} />
}
