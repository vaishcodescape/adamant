// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-strip-context-menu.tsx (MIT).
// A heal tab's menu. Dropped with their features: tab appearance and group editing (repositories
// are the groups, derived and never edited), title editing, task pinning, duplicate, open in new
// window, the split commands and reopen-closed-tab. Move left/right stands in for strip drag until
// P3; "Open repository" and "Copy run ID" are Adamant's own.
import { useId, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, BookMarked, Copy, X } from 'lucide-react'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import { ShortcutHint } from '@/components/ui/shortcut-hint'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
} from '@/components/ui/context-menu'
import { LayoutRegionContextMenuWithItems } from '@/components/layout-editor/region-quick-verbs'
import { useArrangementValue } from '@/lib/layout-overrides'
import { type TabStripPlacement } from '@/lib/layout/layout-arrangement'
import { navigateToTabIntent, repositoryTabIntent } from '@/lib/tab-navigation'
import { useLayoutStore } from '@/stores/layout/layout-store'
import { tabItemId } from '@/stores/tabs/layout'
import { useTabsStore } from '@/stores/tabs/store'
import { type HeaderTab } from '@/stores/tabs/types'
import { stripMoveTarget, type StripMoveDirection } from './strip-move'

interface TabContextMenuContentProps {
  readonly tab: HeaderTab
  readonly canClose: boolean
  readonly canCloseOtherTabs: boolean
  readonly onClose: (tab: HeaderTab) => void
  readonly onCloseOtherTabs: (tab: HeaderTab) => void
}

export function TabContextMenuContent(props: TabContextMenuContentProps): React.ReactNode {
  // `epic.close` is the strip tab's chord (Traycer's id, kept by the port).
  const closeChord = useBindingForAction('epic.close')
  const { tab, canClose, canCloseOtherTabs, onClose, onCloseOtherTabs } = props
  return (
    <ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
      {tab.kind === 'heal' ? <HealTabMenuItems tab={tab} /> : null}
      <TabMoveMenuItems tab={tab} />
      <ContextMenuSeparator />
      <TabStripPlacementMenuItems />
      <ContextMenuSeparator />
      {/* The collapsed rail tile draws no hover ×, so for it this item is the
          only pointer close. Offered everywhere so the menu reads the same in
          every placement. */}
      <ContextMenuItem
        disabled={!canClose}
        onSelect={() => onClose(tab)}
        data-testid={`tab-close-${tab.kind}-${tab.id}-menu`}
      >
        <X />
        Close Tab
        {closeChord === null ? null : (
          <ShortcutHint>
            <span className="ml-auto text-ui-xs text-muted-foreground">
              {formatChordForDisplay(closeChord)}
            </span>
          </ShortcutHint>
        )}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!canCloseOtherTabs}
        onSelect={() => onCloseOtherTabs(tab)}
        data-testid={`tab-close-others-${tab.kind}-${tab.id}`}
      >
        <X />
        Close Other Tabs
      </ContextMenuItem>
    </ContextMenuContent>
  )
}

/** What a heal's menu adds: the way to its repository, and its run id for a terminal or an issue. */
function HealTabMenuItems(props: {
  readonly tab: Extract<HeaderTab, { readonly kind: 'heal' }>
}): ReactNode {
  const navigate = useNavigate()
  const { tab } = props
  const repositoryId = tab.repositoryId
  return (
    <>
      <ContextMenuItem
        // The repository is unknown until the run list names it.
        disabled={repositoryId === null}
        onSelect={() => {
          if (repositoryId === null) return
          navigateToTabIntent(navigate, repositoryTabIntent(repositoryId), undefined)
        }}
        data-testid={`tab-open-repository-${tab.id}`}
      >
        <BookMarked />
        Open Repository
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => {
          void navigator.clipboard.writeText(tab.runId).then(
            () => toast.success('Run ID copied'),
            () => toast.error("Couldn't copy the run ID"),
          )
        }}
        data-testid={`tab-copy-run-id-${tab.id}`}
      >
        <Copy />
        Copy Run ID
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}

/**
 * Reorder from the menu. Availability is read from the same rule the move
 * applies (`stripMoveTarget`), so an item is never offered that would do nothing.
 */
function TabMoveMenuItems(props: { readonly tab: HeaderTab }): ReactNode {
  const { tab } = props
  const itemId = tabItemId({ kind: tab.kind, id: tab.id })
  const backward = useTabsStore((state) =>
    stripMoveTarget(state.items, state.customizations, itemId, 'backward'),
  )
  const forward = useTabsStore((state) =>
    stripMoveTarget(state.items, state.customizations, itemId, 'forward'),
  )
  // A side strip runs top to bottom, so its menu says so.
  const vertical = useArrangementValue('tabStripPlacement') !== 'top'
  const move = (direction: StripMoveDirection): void => {
    const state = useTabsStore.getState()
    const target = stripMoveTarget(state.items, state.customizations, itemId, direction)
    if (target !== null) state.moveRef({ kind: tab.kind, id: tab.id }, target)
  }
  return (
    <>
      <ContextMenuItem
        disabled={backward === null}
        onSelect={() => move('backward')}
        data-testid={`tab-move-backward-${tab.kind}-${tab.id}`}
      >
        <ArrowLeft className={vertical ? 'rotate-90' : undefined} />
        {vertical ? 'Move Up' : 'Move Left'}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={forward === null}
        onSelect={() => move('forward')}
        data-testid={`tab-move-forward-${tab.kind}-${tab.id}`}
      >
        <ArrowRight className={vertical ? 'rotate-90' : undefined} />
        {vertical ? 'Move Down' : 'Move Right'}
      </ContextMenuItem>
    </>
  )
}

const TAB_STRIP_PLACEMENT_OPTIONS: ReadonlyArray<{
  readonly value: TabStripPlacement
  readonly label: string
}> = [
  { value: 'top', label: 'Top' },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
]

/**
 * Where the tabs sit - Top, Left or Right - as one radio group headed
 * "Tabs", shared by a tab's menu and Home's.
 *
 * It reads the STORED placement, not the effective one, because it describes
 * the layout rather than this window. The caller draws the separators around it.
 */
export function TabStripPlacementMenuItems(): ReactNode {
  const placement = useArrangementValue('tabStripPlacement')
  const labelId = useId()
  return (
    <>
      <ContextMenuLabel id={labelId}>Tabs</ContextMenuLabel>
      <ContextMenuRadioGroup value={placement} aria-labelledby={labelId}>
        {TAB_STRIP_PLACEMENT_OPTIONS.map((option) => (
          <ContextMenuRadioItem
            key={option.value}
            value={option.value}
            data-testid={`tab-strip-placement-${option.value}`}
            onSelect={() => {
              const layout = useLayoutStore.getState()
              layout.setArrangement({ ...layout.arrangement, tabStripPlacement: option.value })
            }}
          >
            {option.label}
          </ContextMenuRadioItem>
        ))}
      </ContextMenuRadioGroup>
    </>
  )
}

/** Home's right-click menu: where the tabs sit. */
export function HomeTabContextMenu(props: { readonly children: ReactNode }): ReactNode {
  return (
    <LayoutRegionContextMenuWithItems regionId="homeTab" extraItems={<TabStripPlacementMenuItems />}>
      {props.children}
    </LayoutRegionContextMenuWithItems>
  )
}
