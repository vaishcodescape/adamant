import { useMemo, type ReactNode } from 'react'
import { describeHealPane, useHealPaneOpener } from '@/components/heals/heal-pane-tabs'
import { PaneCanvas } from '@/components/workspace-shell/pane-canvas'
import { type PaneCanvasController } from '@/components/workspace-shell/shell-types'
import {
  HEAL_PANE_POLICY,
  useHealViewStore,
  type HealPaneId,
  type HealPaneLayout,
} from '@/stores/heals/heal-view-store'

interface HealCanvasProps {
  /** The surface's `useId`, which scopes the ids a tab and its pane body share. */
  readonly scopeId: string
  readonly runId: string
  readonly layout: HealPaneLayout
  /** Draws one pane's body. The canvas knows tabs and groups, not what a pane holds. */
  readonly renderPane: (pane: HealPaneId) => ReactNode
}

/** The heal store's layout actions for one run, in the shape the shell's canvas calls. */
function useHealCanvasController(runId: string): PaneCanvasController<HealPaneId> {
  return useMemo(() => {
    const store = useHealViewStore.getState
    return {
      select: (group, pane) => store().selectPane(runId, group, pane),
      close: (pane) => store().closePane(runId, pane),
      closeOthers: (group, pane) => store().closeOtherPanes(runId, group, pane),
      closeToRight: (group, pane) => store().closePanesToRight(runId, group, pane),
      split: (pane, direction) => store().splitPane(runId, pane, direction),
      moveToOtherGroup: (pane) => store().movePaneToOtherGroup(runId, pane),
      move: (pane, group, index) => store().movePane(runId, pane, group, index),
      focusGroup: (group) => store().focusGroup(runId, group),
      closeSecondaryGroup: () => store().closeSecondaryGroup(runId),
      setSplitRatio: (ratio) => store().setSplitRatio(runId, ratio),
    }
  }, [runId])
}

/** The heal's canvas: the workspace shell's, over a heal's four panes. */
export function HealCanvas(props: HealCanvasProps): ReactNode {
  const { runId } = props
  const controller = useHealCanvasController(runId)
  const opener = useHealPaneOpener(runId)
  return (
    <PaneCanvas
      scopeId={props.scopeId}
      testId="heal"
      layout={props.layout}
      policy={HEAL_PANE_POLICY}
      describe={describeHealPane}
      renderPane={props.renderPane}
      controller={controller}
      opener={opener}
      splitBlockedReason="Open Changes, Sandbox or Pull request to split it off"
    />
  )
}
