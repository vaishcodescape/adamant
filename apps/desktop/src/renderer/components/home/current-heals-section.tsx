import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { type RunStatus } from '@adamant/desktop-contract'
import { HEAL_STATUS_LABEL, healTone } from '@/components/heals/heal-status'
import {
  APPROVAL_TONE,
  DONE_TONE,
  FAILURE_TONE,
} from '@/components/notifications/notification-indicator-tones'
import { StatusGlyph } from '@/components/notifications/status-glyph'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { Kbd } from '@/components/ui/kbd'
import { ShortcutHint } from '@/components/ui/shortcut-hint'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useRunsQuery } from '@/hooks/api/use-runs'
import { formatChordForDisplay } from '@/lib/keybindings/chord'
import { useCompactRelativeTime } from '@/lib/relative-time'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import {
  useHealDirectoryStore,
  type HealEntry,
  type RepositoryEntry,
} from '@/stores/heals/heal-directory-store'
import { useHiddenHealsStore, withoutHidden } from '@/stores/heals/hidden-heals-store'
import { useBindingForAction } from '@/stores/settings/keybinding-store'
import { useSystemTabModalActions } from '@/stores/tabs/use-system-tab-modal'

const GROUP_PREVIEW_COUNT = 5
const ROW_SELECTOR = '[data-current-heal-id]'
const MORE_CLASS_NAME =
  'mt-2 ml-1 self-start rounded-sm bg-foreground/6 px-2.5 py-1.25 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'
// The widest label the compact ladder prints for anything from this year, so every row's time
// cell is one width and the repository names beside it line up down the list.
const WIDEST_TIME_LABEL = 'Sep 30'

interface HealGroups {
  readonly needsYou: ReadonlyArray<HealEntry>
  readonly inProgress: ReadonlyArray<HealEntry>
  readonly recent: ReadonlyArray<HealEntry>
}

/** Splits the directory, in the API's newest-first order, by what each heal asks of the user. */
function groupHeals(
  order: ReadonlyArray<string>,
  heals: Readonly<Record<string, HealEntry>>,
): HealGroups {
  const needsYou: HealEntry[] = []
  const inProgress: HealEntry[] = []
  const recent: HealEntry[] = []
  for (const runId of order) {
    const heal = heals[runId]
    if (heal === undefined) continue
    const tone = healTone(heal.status)
    if (tone === 'attention') needsYou.push(heal)
    else if (tone === 'working') inProgress.push(heal)
    else recent.push(heal)
  }
  return { needsYou, inProgress, recent }
}

export function CurrentHealsSection(): ReactNode {
  const order = useHealDirectoryStore((state) => state.order)
  const heals = useHealDirectoryStore((state) => state.heals)
  const repositories = useHealDirectoryStore((state) => state.repositories)
  const loaded = useHealDirectoryStore((state) => state.loaded)
  const hidden = useHiddenHealsStore((state) => state.hidden)
  const hide = useHiddenHealsStore((state) => state.hide)
  // The directory is a copy of this query's answer; the query is read only for what the copy
  // cannot say, which is that the first load failed.
  const runs = useRunsQuery()
  const { openHistory } = useSystemTabModalActions()
  const chord = useBindingForAction('app.history.open')
  const navigate = useNavigate()
  const headingId = useId()
  const sectionRef = useRef<HTMLElement>(null)

  const visibleOrder = withoutHidden(order, heals, hidden)
  const groups = groupHeals(visibleOrder, heals)
  const isEmpty = order.length === 0
  const allCleared = !isEmpty && visibleOrder.length === 0
  const openHeal = (runId: string): void =>
    navigateToTabIntent(navigate, healTabIntent(runId), undefined)
  const onRowKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const section = sectionRef.current
    if (section === null) return
    const targets = Array.from(section.querySelectorAll<HTMLElement>(ROW_SELECTOR))
    const index = targets.indexOf(event.currentTarget)
    if (index < 0) return
    event.preventDefault()
    const delta = event.key === 'ArrowDown' ? 1 : -1
    targets[Math.max(0, Math.min(index + delta, targets.length - 1))]?.focus()
  }
  // Focus moves to the row after the cleared one (or before it, at the end), so a keyboard user
  // is not dropped on the page when the X they pressed goes away.
  const hideHeal = (heal: HealEntry): void => {
    const rows = Array.from(sectionRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])
    const index = rows.findIndex((row) => row.dataset.currentHealId === heal.runId)
    const next = index < 0 ? undefined : (rows[index + 1] ?? rows[index - 1])
    hide(heal.runId, heal.status)
    next?.focus()
  }
  const groupProps = { repositories, onOpen: openHeal, onHide: hideHeal, onRowKeyDown }

  return (
    <section
      ref={sectionRef}
      data-testid="current-heals-section"
      data-tour="activity"
      aria-labelledby={headingId}
      className="mt-7 flex min-h-0 flex-col"
    >
      <div className="mb-3 flex shrink-0 items-center justify-between gap-3 px-1">
        <h2
          id={headingId}
          className="text-overline font-semibold tracking-[0.06em] text-muted-foreground uppercase"
        >
          Current heals
        </h2>
        <button
          type="button"
          onClick={openHistory}
          className="-mr-2 inline-flex min-h-7 items-center gap-2 rounded-sm px-2 py-1 text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground active:press-scrim focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          All heals
          {chord === null ? null : (
            <ShortcutHint>
              <Kbd size="xs">{formatChordForDisplay(chord)}</Kbd>
            </ShortcutHint>
          )}
        </button>
      </div>
      {isEmpty ? (
        <CurrentHealsEmpty
          loaded={loaded}
          errorMessage={runs.isError ? runs.error.message : null}
        />
      ) : allCleared ? (
        <p className="px-4 py-9 text-center text-ui-xs text-pretty text-muted-foreground">
          You cleared every heal from this list. They are still under All heals.
        </p>
      ) : (
        <>
          <CurrentHealGroup title="Needs you" items={groups.needsYou} {...groupProps} />
          <CurrentHealGroup title="In progress" items={groups.inProgress} {...groupProps} />
          <CurrentHealGroup title="Recent" items={groups.recent} {...groupProps} />
        </>
      )}
    </section>
  )
}

/** Nothing to list: still loading, the load failed, or there really are no heals. */
function CurrentHealsEmpty(props: {
  readonly loaded: boolean
  readonly errorMessage: string | null
}): ReactNode {
  if (!props.loaded) {
    return props.errorMessage === null ? (
      <div className="flex justify-center px-4 py-9">
        <MutedAgentSpinner />
      </div>
    ) : (
      <p role="alert" className="px-4 py-9 text-center text-ui-xs text-pretty text-destructive">
        {props.errorMessage}
      </p>
    )
  }
  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-9 text-center">
      <p className="text-ui-sm font-medium">No heals yet</p>
      <p className="max-w-xl text-ui-xs leading-relaxed text-pretty text-muted-foreground">
        Adamant starts one when a watched repository's CI turns red.
      </p>
    </div>
  )
}

function CurrentHealGroup(props: {
  readonly title: string
  readonly items: ReadonlyArray<HealEntry>
  readonly repositories: Readonly<Record<string, RepositoryEntry>>
  readonly onOpen: (runId: string) => void
  readonly onHide: (heal: HealEntry) => void
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}): ReactNode {
  const headingId = useId()
  const [expanded, setExpanded] = useState(false)
  const remaining = props.items.length - GROUP_PREVIEW_COUNT
  if (props.items.length === 0) return null
  const visible = expanded ? props.items : props.items.slice(0, GROUP_PREVIEW_COUNT)
  return (
    <section aria-labelledby={headingId} className="flex flex-col [&+section]:mt-4.5">
      <h3
        id={headingId}
        className="mb-1 flex items-baseline gap-2 px-2.5 text-overline font-semibold tracking-[0.06em] text-muted-foreground uppercase"
      >
        {props.title}
        <span className="text-micro font-normal tracking-normal tabular-nums opacity-80">
          {props.items.length}
        </span>
      </h3>
      <ul className="flex flex-col gap-0.5">
        {visible.map((heal) => (
          <CurrentHealRow
            key={heal.runId}
            heal={heal}
            repository={props.repositories[heal.repositoryId] ?? null}
            onOpen={props.onOpen}
            onHide={props.onHide}
            onRowKeyDown={props.onRowKeyDown}
          />
        ))}
      </ul>
      {!expanded && remaining > 0 ? (
        <button type="button" className={MORE_CLASS_NAME} onClick={() => setExpanded(true)}>
          Show {remaining} more
        </button>
      ) : null}
    </section>
  )
}

// The row is a button with the remove control beside it, not inside it: a button cannot hold
// another button.
function CurrentHealRow(props: {
  readonly heal: HealEntry
  readonly repository: RepositoryEntry | null
  readonly onOpen: (runId: string) => void
  readonly onHide: (heal: HealEntry) => void
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}): ReactNode {
  const { heal, repository } = props
  return (
    <li className="group/list-row flex items-stretch gap-1.5">
      <button
        type="button"
        data-current-heal-id={heal.runId}
        onClick={() => props.onOpen(heal.runId)}
        onKeyDown={props.onRowKeyDown}
        className="group relative flex min-w-0 flex-1 items-center justify-between gap-3 rounded-md p-3 text-left text-ui-sm transition-colors outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:press-scrim"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
            <HealStatusGlyph status={heal.status} />
          </span>
          <span className="truncate font-medium text-foreground">{heal.title}</span>
          {repository === null ? null : (
            <span className="min-w-0 shrink truncate text-ui-xs text-muted-foreground">
              {repository.owner}/{repository.name}
            </span>
          )}
        </span>
        <HealRowTime updatedAt={heal.updatedAt} />
      </button>
      <TooltipWrapper
        label="Remove from this list"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          aria-label={`Remove ${heal.title} from this list`}
          data-testid="current-heal-remove"
          onClick={() => props.onHide(heal)}
          className="inline-flex w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,color,background-color] group-hover/list-row:opacity-100 hover:bg-accent/40 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring active:press-scrim"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </TooltipWrapper>
    </li>
  )
}

/**
 * The strip's status vocabulary at row size: the spinner while a heal works, and the same three
 * tone icons its tabs show for review, done and failed. Named for assistive tech, since the row
 * has no other text that says the state.
 */
function HealStatusGlyph(props: { readonly status: RunStatus }): ReactNode {
  const label = HEAL_STATUS_LABEL[props.status]
  const tone = healTone(props.status)
  if (tone === 'quiet') {
    return (
      <span
        role="img"
        aria-label={label}
        className="size-1.5 rounded-full bg-muted-foreground/60"
      />
    )
  }
  const status =
    tone === 'working'
      ? 'running'
      : tone === 'attention'
        ? APPROVAL_TONE
        : tone === 'success'
          ? DONE_TONE
          : FAILURE_TONE
  return <StatusGlyph status={status} className="size-3.5" testId={undefined} label={label} />
}

/** A leaf, so the minute clock repaints the label and not the row around it. */
function HealRowTime(props: { readonly updatedAt: string }): ReactNode {
  const timestamp = Date.parse(props.updatedAt)
  const label = useCompactRelativeTime(Number.isNaN(timestamp) ? 0 : timestamp)
  return (
    <span className="grid shrink-0 items-center justify-items-end text-ui-xs text-muted-foreground tabular-nums">
      <span aria-hidden className="invisible col-start-1 row-start-1 whitespace-nowrap">
        {WIDEST_TIME_LABEL}
      </span>
      <span className="col-start-1 row-start-1 whitespace-nowrap">
        {Number.isNaN(timestamp) ? '' : label}
      </span>
    </span>
  )
}
