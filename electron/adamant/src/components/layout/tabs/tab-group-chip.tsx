// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-group-chip.tsx (MIT). A group
// is a repository: its name and colour are derived, so the group editor the chip opened in Traycer
// is replaced by a short menu (open the repository, close its tabs).
import { type CSSProperties } from 'react'
import { useId, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { BookMarked, ChevronRight, X } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { navigateToTabIntent, repositoryTabIntent } from '@/lib/tab-navigation'
import { useTitleBarDragSuppression } from '@/stores/layout/title-bar-drag-store'
import { useTabsStore } from '@/stores/tabs/store'
import { type TabGroup } from '@/stores/tabs/tab-groups'
import { cn } from '@/lib/utils'
import { stripGroupMarkKey } from '@/stores/tabs/strip-motion'
import { useStripEntrance } from './use-strip-entrance'

/** A repository group's id is `repo:<repository id>` (`assignRepositoryGroup`). */
const REPOSITORY_GROUP_PREFIX = 'repo:'

export function repositoryIdOfGroup(groupId: string): string | null {
  return groupId.startsWith(REPOSITORY_GROUP_PREFIX)
    ? groupId.slice(REPOSITORY_GROUP_PREFIX.length)
    : null
}

export function TabGroupChip(props: {
  readonly groupId: string
  readonly group: TabGroup
  readonly onClose: (groupId: string) => void
}) {
  const { group, groupId } = props
  const chipRef = useRef<HTMLButtonElement | null>(null)
  // A group a reopen brings back opens its chip first; its tabs follow.
  useStripEntrance(chipRef, stripGroupMarkKey(groupId), 'chip')
  const actions = useTabsStore.getState()
  const navigate = useNavigate()
  const repositoryId = repositoryIdOfGroup(groupId)
  // Over the title band, the menu's items must take their clicks.
  const [menuOpen, setMenuOpen] = useState(false)
  useTitleBarDragSuppression(`group-menu:${useId()}`, menuOpen)
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>
        <TooltipWrapper
          label={group.collapsed ? 'Show this repository’s heals' : 'Hide this repository’s heals'}
          side="bottom"
          sideOffset={6}
          align="start"
        >
          <button
            ref={chipRef}
            type="button"
            // A strip member of its own: a closing slot's spacer is placed
            // relative to it (`strip-exit-ghosts.ts`).
            data-strip-group-chip={groupId}
            aria-label={`${group.name || 'Unnamed group'}: ${group.collapsed ? 'expand' : 'collapse'} group`}
            aria-expanded={!group.collapsed}
            className="relative mx-1 flex min-h-6 max-w-48 shrink-0 items-center gap-1 self-center rounded-md bg-[var(--swatch)] px-2 text-ui-xs font-medium text-black transition-[filter] duration-150 hover:brightness-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:brightness-95 [-webkit-app-region:no-drag]"
            style={{ '--swatch': group.color } as CSSProperties}
            onClick={(event) => {
              event.preventDefault()
              actions.setGroupCollapsed(groupId, !group.collapsed)
            }}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3 transition-transform duration-150 ease-spring',
                !group.collapsed && 'rotate-90',
              )}
            />
            {group.name ? <span className="truncate">{group.name}</span> : null}
          </button>
        </TooltipWrapper>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={repositoryId === null}
          onSelect={() => {
            if (repositoryId === null) return
            navigateToTabIntent(navigate, repositoryTabIntent(repositoryId), undefined)
          }}
          data-testid={`tab-group-open-repository-${groupId}`}
        >
          <BookMarked />
          Open Repository
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => props.onClose(groupId)}
          data-testid={`tab-group-close-${groupId}`}
        >
          <X />
          Close Group
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
