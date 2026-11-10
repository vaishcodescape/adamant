// Ported from traycer clients/gui-app/src/components/settings/settings-sidebar.tsx (MIT). The host
// picker, environment picker, add-host dialog, Getting started progress ring, sidebar artwork and
// analytics are gone with hosts, environments, onboarding and telemetry (dropped).
import { Fragment, useEffect, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import { cn } from '@/lib/utils'
import {
  SETTINGS_SECTION_GROUPS,
  visibleSettingsSections,
  type SettingsSection,
  type SettingsSectionId,
} from '@/lib/settings-sections'
import {
  singleDigitLeaderDigitFor,
  useSettingsLeaderModifierForIndex,
} from '@/providers/keybinding-context'
import { LeaderDigitBadge } from '@/components/ui/leader-digit-badge'
import { leaderHint } from '@/components/ui/leader-digit-shortcuts'
import { SettingsSearch } from '@/components/settings/settings-search-box'
import { isSettingsSearchActive } from '@/lib/settings-search/settings-search'
import { useSettingsSearchStore } from '@/stores/settings/settings-search-store'
import { settingsRouteOptions } from '@/stores/tabs/kinds/settings'

export type SettingsSidebarMode =
  | { readonly kind: 'route' }
  | {
      readonly kind: 'modal'
      readonly activeSection: SettingsSectionId
      readonly onSelect: (section: SettingsSectionId) => void
    }

/**
 * "rail" is the desktop two-pane nav column; "mobile-list" is the same
 * sections rendered as a full-width drill-down list (the `/settings` index on
 * phones).
 */
export type SettingsSidebarVariant = 'rail' | 'mobile-list'

export interface SettingsSidebarProps {
  readonly mode: SettingsSidebarMode
  readonly variant: SettingsSidebarVariant
}

/**
 * The sidebar carries the scope model: Application, Account and Environment,
 * each a heading over its sections. The groups are not levels of navigation;
 * see `settings-sections.ts` for the grouping itself.
 */
export function SettingsSidebar(props: SettingsSidebarProps) {
  // Read here, not in the search component, because a running search REPLACES
  // this list — the rail cannot ask a child whether to render its own body.
  // Held in the store so the modal frame around the rail can see a search is
  // running (Escape clears it before it closes anything), but scoped to this
  // mount: two rails are never on screen at once, and a remembered query would
  // greet the next visit with a filtered rail and no memory of why.
  const query = useSettingsSearchStore((state) => state.query)
  const setQuery = useSettingsSearchStore((state) => state.setQuery)
  useEffect(() => () => setQuery(''), [setQuery])
  const searching = isSettingsSearchActive(query)
  // The OFFERED list, and the same one the leader digits index: a row's `index`
  // below is what `singleDigitLeaderDigitFor` badges it with, and
  // `switchToSettingsSection` walks this list to resolve that digit back to a
  // section.
  const sections = visibleSettingsSections()
  // A group with no section in this build (Guide, until Getting started lands)
  // draws nothing: a heading over an empty list is a label for nothing.
  const groups = SETTINGS_SECTION_GROUPS.filter((group) =>
    sections.some((section) => section.group === group.id),
  )
  return (
    <aside
      data-settings-sidebar
      className={cn(
        'flex shrink-0 flex-col gap-1 overflow-y-auto bg-background p-4',
        props.variant === 'rail'
          ? 'w-[clamp(13rem,20vw,17rem)] border-r border-border/60'
          : 'w-full',
      )}
    >
      <SettingsSearch query={query} onQueryChange={setQuery} />
      {/* The results took this space. Keeping the section list under them
          would put two competing lists in one column, and the top one already
          names the section every row belongs to. */}
      {searching
        ? null
        : groups.map((group, groupIndex) => (
            <Fragment key={group.id}>
              {groupIndex === 0 ? null : <SettingsSidebarGroupRule />}
              <SettingsSidebarGroupHeader label={group.label} />
              <div className="flex flex-col gap-0.5">
                {sections.map((section, index) =>
                  section.group === group.id ? (
                    <SettingsSidebarItem
                      key={section.id}
                      section={section}
                      index={index}
                      mode={props.mode}
                      variant={props.variant}
                    />
                  ) : null,
                )}
              </div>
            </Fragment>
          ))}
    </aside>
  )
}

/**
 * Whether `pathname` is this section's route, matching on whole path segments
 * rather than by prefix, so no section id can ever light up another's row.
 */
function isSectionPathname(pathname: string, sectionId: SettingsSectionId): boolean {
  const base = `/settings/${sectionId}`
  return pathname === base || pathname.startsWith(`${base}/`)
}

/**
 * The tier boundary, drawn edge to edge.
 *
 * It bleeds past the rail's padding (`-mx-4`) so it reads as a division OF the
 * rail rather than a box drawn inside it.
 */
function SettingsSidebarGroupRule(): ReactNode {
  return <div aria-hidden className="-mx-4 my-3 border-t border-border/60" />
}

function SettingsSidebarGroupHeader(props: { readonly label: string }): ReactNode {
  return (
    <h2 className="mb-1 px-3 font-semibold text-ui-xs tracking-wide text-muted-foreground/70 uppercase">
      {props.label}
    </h2>
  )
}

interface SettingsSidebarItemProps {
  section: SettingsSection
  index: number
  mode: SettingsSidebarMode
  variant: SettingsSidebarVariant
}

function SettingsSidebarItem(props: SettingsSidebarItemProps) {
  const { section, index, mode, variant } = props
  const badgeModifier = useSettingsLeaderModifierForIndex(index)
  const Icon = section.icon
  const digit = singleDigitLeaderDigitFor(index)
  const baseClass = cn(
    'inline-flex items-center gap-3 rounded-md px-3 text-ui-sm transition-colors',
    variant === 'mobile-list' ? 'py-3' : 'py-2',
  )
  const badge = (
    <span className="flex min-w-5 justify-end">
      <AnimatePresence initial={false}>
        {badgeModifier === null ? null : (
          <LeaderDigitBadge
            key={`${badgeModifier}:${section.id}`}
            digit={digit}
            modifier={badgeModifier}
            ariaLabel={leaderHint(digit, badgeModifier, 'to open', section.label)}
            testId={`settings-section-digit-${digit}`}
            className={undefined}
          />
        )}
      </AnimatePresence>
    </span>
  )
  const label = <span className="min-w-0 flex-1 truncate">{section.label}</span>
  if (mode.kind === 'modal') {
    const active = mode.activeSection === section.id
    return (
      <button
        type="button"
        data-testid={`settings-sidebar-item-${section.id}`}
        onClick={() => {
          mode.onSelect(section.id)
        }}
        className={cn(
          baseClass,
          'text-left',
          active
            ? 'bg-accent text-accent-foreground'
            : 'text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" />
        {label}
        {badge}
      </button>
    )
  }
  return (
    <SettingsSidebarRouteItem
      section={section}
      label={label}
      badge={badge}
      baseClass={baseClass}
      variant={variant}
    />
  )
}

function SettingsSidebarRouteItem(props: {
  readonly section: SettingsSection
  readonly label: ReactNode
  readonly badge: ReactNode
  readonly baseClass: string
  readonly variant: SettingsSidebarVariant
}) {
  const { section, label, badge, baseClass, variant } = props
  const Icon = section.icon
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const active = isSectionPathname(pathname, section.id)
  // The rail replaces: its sections are peers on one screen, and back should
  // leave settings, not replay every section clicked. The mobile list pushes:
  // there a section is a full-screen drill-down BELOW the list, and a replace
  // would make back-swipe skip the list and land on whatever preceded
  // settings entirely.
  return (
    <Link
      {...settingsRouteOptions(section.id)}
      replace={variant !== 'mobile-list'}
      data-testid={`settings-sidebar-item-${section.id}`}
      className={cn(
        baseClass,
        active
          ? 'bg-accent text-accent-foreground'
          : 'text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" />
      {label}
      {badge}
      {variant === 'mobile-list' ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
      ) : null}
    </Link>
  )
}
