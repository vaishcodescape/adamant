import { type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { SettingsSegmentedControl } from '@/components/settings/controls/settings-segmented-control'
import { SettingsSubgroup } from '@/components/settings/controls/settings-subgroup'
import { LAYOUT } from '@/components/settings/panels/layout-settings.definitions'
import { SettingsGroup } from '@/components/settings/settings-group'
import { SettingsPanelShell } from '@/components/settings/settings-panel-shell'
import { SettingsRow } from '@/components/settings/settings-row'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useArrangementValue, useBarPlacement, useRegionShown } from '@/lib/layout-overrides'
import {
  DEFAULT_ARRANGEMENT,
  withBarHost,
  type BarHost,
  type BarRegionId,
  type EdgeSide,
  type LayoutArrangement,
  type TabStripPlacement,
  type TaskTabLayout,
} from '@/lib/layout/layout-arrangement'
import {
  type SettingsGroupDefinition,
  type SettingsRowDefinition,
} from '@/lib/settings-search/settings-definitions'
import { cn } from '@/lib/utils'
import { useSettingsDensity } from '@/providers/settings-density-context'
import { DEFAULT_LAYOUT_VALUES, useLayoutStore } from '@/stores/layout/layout-store'

const TAB_PLACEMENT_OPTIONS: ReadonlyArray<{ value: TabStripPlacement; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
]

const TAB_OVERFLOW_OPTIONS: ReadonlyArray<{ value: TaskTabLayout; label: string }> = [
  { value: 'scroll', label: 'Scroll' },
  { value: 'shrink', label: 'Shrink' },
]

const HOST_OPTIONS: ReadonlyArray<{ value: BarHost; label: string }> = [
  { value: 'status-bar', label: 'Status bar' },
  { value: 'header', label: 'Tab strip' },
]

const SIDE_OPTIONS: ReadonlyArray<{ value: EdgeSide; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
]

/** Writes one change to the stored arrangement, read at the moment of the click. */
function updateArrangement(change: (current: LayoutArrangement) => LayoutArrangement): void {
  const layout = useLayoutStore.getState()
  layout.setArrangement(change(layout.arrangement))
}

/**
 * Settings ▸ Layout: where the tabs sit, whether Home has a tab, and where the two readings
 * live. The page keeps nothing itself; each control reads and writes the layout store, so a
 * change made from a right-click menu on the chrome shows here, and the other way round.
 */
export function LayoutSettingsPanel(): ReactNode {
  const compact = useSettingsDensity() === 'compact'
  const tabPlacement = useArrangementValue('tabStripPlacement')
  const tabOverflow = useArrangementValue('taskTabLayout')
  const homeTabShown = useRegionShown('homeTab')
  const setRegionValues = useLayoutStore((state) => state.setRegionValues)

  return (
    <SettingsPanelShell
      title={LAYOUT.page.label}
      description={LAYOUT.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className={cn('flex flex-col', compact ? 'gap-3.5' : 'gap-5')}>
        <SettingsGroup
          group={LAYOUT.definitions.tabs}
          showTitle
          tone="default"
          dataTestId="settings-layout-tabs"
          fill={false}
        >
          <SettingsRow
            row={LAYOUT.definitions.tabPlacement}
            control={
              <SettingsSegmentedControl
                value={tabPlacement}
                options={TAB_PLACEMENT_OPTIONS}
                onChange={(next) =>
                  updateArrangement((current) => ({ ...current, tabStripPlacement: next }))
                }
                ariaLabel={LAYOUT.definitions.tabPlacement.label}
                disabled={false}
              />
            }
          />
          <SettingsRow
            row={LAYOUT.definitions.tabOverflow}
            hint={
              tabPlacement === 'top'
                ? undefined
                : 'Applies while the tabs are on top. A side strip lists them and scrolls.'
            }
            control={
              <SettingsSegmentedControl
                value={tabOverflow}
                options={TAB_OVERFLOW_OPTIONS}
                onChange={(next) =>
                  updateArrangement((current) => ({ ...current, taskTabLayout: next }))
                }
                ariaLabel={LAYOUT.definitions.tabOverflow.label}
                disabled={tabPlacement !== 'top'}
              />
            }
          />
          <SettingsRow
            row={LAYOUT.definitions.homeTab}
            control={
              <Switch
                checked={homeTabShown}
                onCheckedChange={(checked) =>
                  setRegionValues('homeTab', { shown: checked ? 'shown' : 'hidden' })
                }
                aria-label={LAYOUT.definitions.homeTab.label}
                data-testid="settings-layout-home-tab"
              />
            }
          />
        </SettingsGroup>

        <SettingsGroup
          group={LAYOUT.definitions.readings}
          showTitle
          tone="default"
          dataTestId="settings-layout-readings"
          fill={false}
        >
          <ReadingSubgroup
            region="usageLimits"
            group={LAYOUT.definitions.usageLimits}
            placementRow={LAYOUT.definitions.usagePlacement}
            sideRow={LAYOUT.definitions.usageSide}
          />
          <ReadingSubgroup
            region="resourceMonitor"
            group={LAYOUT.definitions.resourceMonitor}
            placementRow={LAYOUT.definitions.resourcePlacement}
            sideRow={LAYOUT.definitions.resourceSide}
          />
        </SettingsGroup>

        <SettingsGroup
          group={LAYOUT.definitions.reset}
          showTitle
          tone="default"
          dataTestId="settings-layout-reset"
          fill={false}
        >
          <SettingsRow
            row={LAYOUT.definitions.resetLayout}
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="settings-layout-reset-button"
                onClick={() => {
                  const layout = useLayoutStore.getState()
                  layout.setArrangement(DEFAULT_ARRANGEMENT)
                  layout.setRegionValues('homeTab', DEFAULT_LAYOUT_VALUES.homeTab)
                  layout.setRegionValues('usageLimits', DEFAULT_LAYOUT_VALUES.usageLimits)
                  layout.setRegionValues('resourceMonitor', DEFAULT_LAYOUT_VALUES.resourceMonitor)
                }}
              >
                <RotateCcw />
                Reset layout
              </Button>
            }
          />
        </SettingsGroup>
      </div>
    </SettingsPanelShell>
  )
}

/**
 * One reading as a card of its own: the switch that shows it, and under it where it sits. The
 * rows are drawn only while the reading is on, because they place something that is not there
 * otherwise; switching it back on brings them back as they were.
 */
function ReadingSubgroup(props: {
  readonly region: BarRegionId
  readonly group: SettingsGroupDefinition
  readonly placementRow: SettingsRowDefinition
  readonly sideRow: SettingsRowDefinition
}): ReactNode {
  const { region, group } = props
  const shown = useRegionShown(region)
  const placement = useBarPlacement(region)
  const setRegionValues = useLayoutStore((state) => state.setRegionValues)
  const inStatusBar = placement.host === 'status-bar'

  return (
    <SettingsSubgroup
      group={group}
      icon={null}
      control={
        <Switch
          checked={shown}
          onCheckedChange={(checked) =>
            setRegionValues(region, { shown: checked ? 'shown' : 'hidden' })
          }
          aria-label={`Show ${group.label}`}
          data-testid={`settings-layout-show-${region}`}
        />
      }
      open={shown}
      level={3}
      dataTestId={`settings-layout-${region}`}
    >
      <SettingsRow
        row={props.placementRow}
        control={
          <SettingsSegmentedControl
            value={placement.host}
            options={HOST_OPTIONS}
            onChange={(host) => updateArrangement((current) => withBarHost(current, region, host))}
            ariaLabel={`${group.label}: ${props.placementRow.label}`}
            disabled={false}
          />
        }
      />
      <SettingsRow
        row={props.sideRow}
        status={
          inStatusBar
            ? 'Which end of the status bar the reading is drawn at.'
            : 'Applies while the reading is in the status bar. The tab strip has one place for readings.'
        }
        control={
          <SettingsSegmentedControl
            value={placement.side}
            options={SIDE_OPTIONS}
            onChange={(side) =>
              updateArrangement((current) =>
                region === 'usageLimits'
                  ? { ...current, usageSide: side }
                  : { ...current, resourceSide: side },
              )
            }
            ariaLabel={`${group.label}: ${props.sideRow.label}`}
            disabled={!inStatusBar}
          />
        }
      />
    </SettingsSubgroup>
  )
}
