// Ported from traycer clients/gui-app/src/components/layout/tabs/header-tab-visual.tsx (MIT).
// A tab is a heal: its activity is the run's status. The split member chrome, the pair preview and
// the layout editor's session tab mark are gone with those features (split UI, layout editor).
import { type ReactNode } from 'react'
import { useSurfaceNotificationIndicatorState } from '@/components/notifications/notification-indicator-context'
import { HoverCard } from '@/components/ui/hover-card'
import { useHealActivityStatus } from '@/hooks/heals/use-heal-activity'
import { cn } from '@/lib/utils'
import { usePublishTravelOutline } from './strip-selection-travel'
import { useSurfaceJoinPane } from './surface-join-pane'
import { TabChromeBackground, TabColorEdgeLine } from './tab-chrome-background'
import { useHeaderTabTitle } from './header-tab-presentation'
import { TAB_BOX_CLASS } from './tab-chrome-tokens'
import { tabAppearance, type HeaderTab, type HeaderTabAppearance } from '@/stores/tabs/types'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'
import { type HeaderTabDragGhost } from '@/components/epic-canvas/dnd/dnd-store'
import { TabLeadingIcon } from './tab-leading-icon'
import { type SheetJoinPane } from './side-strip/side-tab-join'
import { SideTabHoverCardBody } from './side-strip/side-tab-hover-card'
import { railBadgeOf } from './side-strip/rail-badge-kind'
import { useSideTabLiveAgents } from './side-strip/side-tab-live-agents'

/**
 * Traycer's label colour for the layout editor's session tab, which sits on a
 * full-strength fill. No Adamant tab is one (the editor is dropped); the side
 * strip's row still names the class, so it stays exported.
 */
export const SESSION_TAB_LABEL_CLASS = 'text-background'

interface HeaderTabVisualProps {
  readonly tab: HeaderTab
  readonly appearance: HeaderTabAppearance | null
  readonly indicatorState: NotificationIndicatorState
  readonly displayName: string
  readonly isActive: boolean
  /** Whether the active tab runs into its task's sheet; see `TabChromeBackground`. */
  readonly joined: boolean
  /** The selection is still sliding here; see `strip-selection-travel.ts`. */
  readonly concealed: boolean
  readonly titleControl: ReactNode
  readonly trailingControl: ReactNode
  readonly leaderVisible: boolean
  /**
   * Whether the hover card may open: shut while a drag source is active on
   * this tab - the same gate the vertical strip's row applies
   * (`hoverCardAllowed`, `side-tab-row.tsx`).
   */
  readonly enabled: boolean
}

/** Shared tab paint; activation, drag registration and controls belong to callers. */
export function HeaderTabVisual(props: HeaderTabVisualProps) {
  const runId = props.tab.kind === 'heal' ? props.tab.runId : null
  const activityStatus = useHealActivityStatus(runId)
  const color = props.appearance?.color ?? null
  const badge = railBadgeOf(props.indicatorState)
  const agents = useSideTabLiveAgents(runId)
  const joinPane = useSurfaceJoinPane(props.joined ? props.tab : null, 'top')
  return (
    <>
      <TabChrome
        isActive={props.isActive}
        joined={joinPane}
        concealed={props.concealed}
        color={color}
        session={false}
      />
      <span className="relative z-20 flex min-w-0 flex-1 items-center justify-center gap-1.5 outline-none group-data-[tab-layout=shrink]/strip:overflow-hidden">
        <TabLeadingIcon
          icon={props.tab.icon}
          identity={props.appearance}
          // A heal is titled by its repository and commit; no title is ever generated.
          titleGenerationPending={false}
          activityStatus={activityStatus}
          indicatorState={props.indicatorState}
          tabId={props.tab.id}
        />
        {props.titleControl ?? (
          <span
            className="header-tab-label relative flex min-w-0 flex-1 items-center gap-1.5 text-left"
            data-leader-visible={props.leaderVisible}
          >
            <HoverCard
              trigger={
                <span className="block min-w-0 flex-1">
                  <span
                    data-testid={`tab-title-${props.tab.kind}-${props.tab.id}`}
                    className="header-tab-title block"
                  >
                    <span className="header-tab-title-text">{props.displayName}</span>
                  </span>
                </span>
              }
              content={
                <SideTabHoverCardBody title={props.displayName} badge={badge} agents={agents} />
              }
              appearance="preview"
              semantics={{ role: 'tooltip' }}
              side="bottom"
              align="center"
              sideOffset={4}
              enabled={props.enabled}
              open={null}
              onOpenChange={null}
              testId="header-tab-hover-card"
              className="w-[min(90vw,18rem)] p-3 text-ui-xs"
            />
            {props.trailingControl}
          </span>
        )}
      </span>
    </>
  )
}

/** The tab as a passive picture: no controls, no hover card. */
export function HeaderTabPreview(props: {
  readonly tab: HeaderTab
  readonly ghost: HeaderTabDragGhost | null
  readonly isActive: boolean
  readonly joined: boolean
}) {
  const { displayName } = useHeaderTabTitle(props.tab)
  const indicatorState = useSurfaceNotificationIndicatorState(
    props.tab.kind === 'heal' ? props.tab.runId : null,
  )
  return (
    <HeaderTabVisual
      tab={props.tab}
      isActive={props.isActive}
      joined={props.joined}
      appearance={props.ghost === null ? tabAppearance(props.tab) : props.ghost.appearance}
      indicatorState={props.ghost?.indicatorState ?? indicatorState}
      displayName={displayName}
      concealed={false}
      titleControl={null}
      trailingControl={null}
      leaderVisible={false}
      enabled={false}
    />
  )
}

/**
 * An inactive tab's colour: the edge-to-edge line, for every coloured tab (a
 * group member's chains with its siblings into one strip); the session tab
 * wears none.
 */
function InactiveColorMark(props: { readonly color: string | null; readonly session: boolean }) {
  if (props.color === null || props.session) return null
  return <TabColorEdgeLine color={props.color} />
}

export function TabChrome(props: {
  readonly isActive: boolean
  /** The pane of its sheet the active tab runs into, or `null` unjoined. */
  readonly joined: SheetJoinPane | null
  /**
   * The selection traveller is still on its way to this tab: the box stays
   * laid out but unpainted, so the traveller lands on exactly its rect and
   * the two swap without a seam.
   */
  readonly concealed: boolean
  readonly color: string | null
  /** Traycer's layout-editor tab, which keeps a coloured box and never joins. Always false here. */
  readonly session: boolean
}) {
  // While the traveller stands in for this box, it wears this box's colour.
  const concealed = props.isActive && props.concealed && !props.session
  usePublishTravelOutline(concealed, props.color)
  if (!props.isActive) {
    return (
      <>
        <InactiveColorMark color={props.color} session={props.session} />
        <span
          aria-hidden
          data-testid="tab-hover-box"
          className={cn(
            TAB_BOX_CLASS,
            'bg-foreground/5 opacity-0 transition-opacity duration-150 ease-out group-focus-visible/tab:opacity-100 group-has-[:focus-visible]/tab:opacity-100 group-hover/tab:opacity-100',
          )}
        />
      </>
    )
  }
  // A coloured tab joins like any other: the join is what draws the tab cap -
  // the box opening into its sheet, the bridge's sides and its two concave
  // feet - and it draws that whole outline in `borderColor` below, so a
  // coloured active tab traces the pre-#2021 cap in its own colour (see
  // `TabChromeBackground`). The editor's own tab is a mode, not a place: it
  // keeps its coloured box and never joins the sheet.
  const joined = props.session ? null : props.joined
  return (
    <>
      {/* Concealed, it keeps its colour line until the traveller lands, so a
          group's line has no gap under the tab being travelled to. */}
      {concealed ? <InactiveColorMark color={props.color} session={props.session} /> : null}
      <TabChromeBackground
        // ACTIVE, the editor's tab is the colour and wears none of it on its
        // edge (L-163): the fill is the token at full strength and the stroke is
        // the sheets' border, so the frame around the screen owns the only
        // amber LINE while a session is live and this tab is the only amber
        // OBJECT. A dilution cannot do that job: every share of the token over
        // `--background` trades the tab reading as coloured against its own
        // label staying legible on it, and the largest that clears 4.5:1 on all
        // the built-in palettes is 4.5% - a tab indistinguishable from the strip
        // it sits in. Nor can a stroke in the colour, because the frame's dotted
        // run and the tab's top edge share a line to within a quarter of a pixel
        // and read as one broken stroke.
        // `layout-editor-contrast.test.ts` measures the label on this fill.
        fill={
          props.session ? (props.color ?? 'var(--color-background)') : 'var(--color-background)'
        }
        borderColor={
          props.session ? 'var(--canvas-border)' : (props.color ?? 'var(--canvas-border)')
        }
        joined={joined}
        className={cn(
          'transition-opacity duration-300 ease-spring',
          props.concealed && 'invisible',
        )}
      />
    </>
  )
}
