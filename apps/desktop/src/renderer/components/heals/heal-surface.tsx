// A heal on the workspace shell: the rail, the sidebar panel it switches, and a canvas of
// tabbed panes, over one run.
import { useId, useMemo, type ReactNode } from 'react'
import { HealCanvas } from '@/components/heals/heal-canvas'
import { HealHeader } from '@/components/heals/heal-header'
import { HealRail } from '@/components/heals/heal-rail'
import { HealSidebar } from '@/components/heals/heal-sidebar'
import { buildHealTimeline } from '@/components/heals/heal-timeline'
import { HealChangesPane } from '@/components/heals/panes/changes-pane'
import { HealPullRequestPane } from '@/components/heals/panes/pull-request-pane'
import { HealSandboxPane } from '@/components/heals/panes/sandbox-pane'
import { HealTranscriptPane } from '@/components/heals/panes/transcript-pane'
import { PaneFrame } from '@/components/workspace-shell/pane-frame'
import { useShellKeybindings } from '@/components/workspace-shell/use-shell-keybindings'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useDataClient } from '@/hooks/api/use-data-client'
import { useRunQuery } from '@/hooks/api/use-runs'
import { HealPipelineStrip } from '@/components/heals/heal-pipeline-strip'
import { HealSupervisionPanel } from '@/components/heals/heal-supervision-panel'
import { deployJourneyOf, visibleHealKind } from '@/lib/heals/deploy-journey'
import { buildReviewPacket } from '@/lib/heals/review-packet'
import { cn } from '@/lib/utils'
import { healTitle, useHealEntry, useRepositoryEntry } from '@/stores/heals/heal-directory-store'
import {
  HEAL_PANEL_IDS,
  healLayoutOf,
  useHealLayout,
  useHealViewStore,
  type HealPaneId,
  type HealPanelId,
} from '@/stores/heals/heal-view-store'

/** The API answers a missing run in these words. */
const NOT_FOUND = /not found|answered 404/i

/**
 * A heal's tab: the header, the rail that switches the sidebar panel, and the canvas whose tab
 * strip switches the open pane. Keyed by run, so one heal's scroll and focus never carry over
 * to the next when the route only changes its parameter.
 */
export function HealSurface(props: { readonly runId: string }): ReactNode {
  return <HealSurfaceBody key={props.runId} runId={props.runId} />
}

function HealSurfaceBody(props: { readonly runId: string }): ReactNode {
  const { runId } = props
  const scopeId = useId()
  const client = useDataClient()
  const query = useRunQuery(runId)
  const detail = query.data ?? null
  const entry = useHealEntry(runId)
  const repository = useRepositoryEntry(detail?.run.repositoryId ?? entry?.repositoryId ?? null)
  const storedPanel = useHealViewStore((state) => state.panel)
  const togglePanel = useHealViewStore((state) => state.togglePanel)
  const kind = visibleHealKind(detail?.run.kind, entry?.kind)
  // The Deploy panel is a CD heal's alone. One remembered from a CD heal opens the timeline here.
  const panels = kind === 'cd' ? HEAL_PANEL_IDS : HEAL_PANEL_IDS.filter((id) => id !== 'deploy')
  const panel = storedPanel === 'deploy' && kind !== 'cd' ? 'timeline' : storedPanel
  // Clicking the panel on show toggles the one stored, so a Timeline standing in for Deploy
  // still collapses on a click as the open panel does.
  const selectPanel = (id: HealPanelId): void =>
    togglePanel(id === panel && storedPanel !== null ? storedPanel : id)
  const journey = useMemo(() => {
    if (detail === null || kind !== 'cd') return null
    // A directory row can already say cd while the cached detail still says ci.
    const shown = detail.run.kind === 'cd' ? detail : { ...detail, run: { ...detail.run, kind } }
    return deployJourneyOf(shown)
  }, [detail, kind])
  const layout = useHealLayout(runId)
  useHealKeybindings(runId)

  const timeline = useMemo(
    () =>
      detail === null
        ? null
        : buildHealTimeline({
            status: detail.run.status,
            events: detail.auditEvents,
            prNumber: detail.prPublication?.number ?? null,
          }),
    [detail],
  )

  const reviewPacket = useMemo(
    () => (detail === null ? null : buildReviewPacket(detail, repository, kind)),
    [detail, repository, kind],
  )

  const title =
    entry?.title ??
    (detail === null ? 'Heal' : healTitle(repository?.name ?? null, detail.run.sourceSha))
  const header = (
    <HealHeader
      title={title}
      status={detail?.run.status ?? entry?.status ?? null}
      kind={kind}
      environment={journey?.environment ?? null}
      loading={client !== null && detail === null && !query.isError}
      repository={repository}
      startedAt={detail?.run.createdAt ?? entry?.createdAt ?? null}
      pullRequest={detail?.prPublication ?? null}
      deployOutcome={journey?.outcome ?? null}
    />
  )
  const retry = (): void => {
    void query.refetch()
  }

  let body: ReactNode
  if (client === null) {
    // Nobody is signed in (or this is a plain browser with no session): there is no run to ask for.
    body = (
      <HealMessage title="Sign in to see this heal" note={null} alert={false}>
        {null}
      </HealMessage>
    )
  } else if (detail === null || timeline === null) {
    if (query.isError) {
      const missing = NOT_FOUND.test(query.error.message)
      body = (
        <HealMessage
          title={missing ? 'This heal was not found' : 'This heal could not be loaded'}
          note={missing ? `No run has the id ${runId}.` : query.error.message}
          alert
        >
          <RetryButton busy={query.isFetching} onRetry={retry} />
        </HealMessage>
      )
    } else {
      body = (
        <HealWorkspace
          rail={
            <HealRail
              scopeId={scopeId}
              activePanel={panel}
              panels={panels}
              counts={{}}
              onSelect={selectPanel}
              dividesSidebar={panel !== null}
            />
          }
          sidebar={
            panel === null ? null : (
              <HealSidebar
                scopeId={scopeId}
                runId={runId}
                panel={panel}
                detail={null}
                timeline={null}
                loading
              />
            )
          }
        >
          <HealCanvasSkeleton />
        </HealWorkspace>
      )
    }
  } else {
    const counts: Partial<Record<HealPanelId, number>> = {
      changes: detail.latestPatch?.files.length ?? 0,
      sandbox: detail.sandboxResults.length,
    }
    const renderPane = (pane: HealPaneId): ReactNode => {
      switch (pane) {
        case 'transcript':
          return <HealTranscriptPane runId={runId} timeline={timeline} />
        case 'changes':
          return <HealChangesPane runId={runId} patch={detail.latestPatch} />
        case 'sandbox':
          return (
            <HealSandboxPane
              results={detail.sandboxResults}
              triage={detail.triage}
              patchAttempts={detail.patchAttempts}
              hitlDecisions={detail.hitlDecisions}
              evidenceSummary={detail.evidenceSummary}
              validation={reviewPacket?.validationResults}
              correlatedAttempts={reviewPacket?.candidateAttempts}
              recoveryCount={reviewPacket?.reviewStatus.recoveryCount}
              limitations={reviewPacket?.limitations}
              failureClassification={detail.observability?.failureClassification}
            />
          )
        case 'pull-request':
          return (
            <HealPullRequestPane
              publication={detail.prPublication}
              status={detail.run.status}
              repository={repository}
              branch={detail.run.targetBranch}
              packet={reviewPacket ?? undefined}
              onOpenPane={(pane, target) =>
                useHealViewStore.getState().openPane(runId, pane, target ?? null)
              }
            />
          )
      }
    }
    body = (
      <>
        {query.isError ? (
          // The run on screen is the last good answer; say that it has stopped updating.
          <div
            role="alert"
            data-testid="heal-refresh-error"
            className="flex min-h-9 shrink-0 items-center gap-3 border-t border-canvas-border/70 bg-destructive/10 px-4 py-1 text-ui-xs text-destructive"
          >
            <span className="min-w-0 flex-1 truncate">
              Could not refresh this heal: {query.error.message}
            </span>
            <RetryButton busy={query.isFetching} onRetry={retry} />
          </div>
        ) : null}
        <HealSupervisionPanel
          detail={detail}
          repository={repository}
          onRefresh={retry}
          isRefreshing={query.isFetching}
          reviewPacket={reviewPacket ?? undefined}
        />
        <HealWorkspace
          rail={
            <HealRail
              scopeId={scopeId}
              activePanel={panel}
              panels={panels}
              counts={counts}
              onSelect={selectPanel}
              dividesSidebar={panel !== null}
            />
          }
          sidebar={
            panel === null ? null : (
              <HealSidebar
                scopeId={scopeId}
                runId={runId}
                panel={panel}
                detail={
                  kind === 'cd' && detail.run.kind !== 'cd'
                    ? { ...detail, run: { ...detail.run, kind } }
                    : detail
                }
                timeline={timeline}
                loading={false}
              />
            )
          }
        >
          <HealCanvas scopeId={scopeId} runId={runId} layout={layout} renderPane={renderPane} />
        </HealWorkspace>
      </>
    )
  }

  return (
    <div
      data-testid="heal-surface"
      data-run-id={runId}
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-canvas text-canvas-foreground"
    >
      {header}
      {timeline === null ? null : (
        <HealPipelineStrip stages={timeline.stages} journey={journey?.steps ?? null} />
      )}
      {body}
    </div>
  )
}

/** The pane actions, acting on this heal while it is the surface on screen. */
function useHealKeybindings(runId: string): void {
  const store = useHealViewStore.getState
  const focusedActive = (): HealPaneId => {
    const layout = healLayoutOf(store().layouts, runId)
    return layout.focused === 'secondary' && layout.secondary !== null
      ? layout.secondary.active
      : layout.primary.active
  }
  useShellKeybindings({
    'pane.tab.next': () => store().cyclePane(runId, 1),
    'pane.tab.prev': () => store().cyclePane(runId, -1),
    'pane.tab.close': () => store().closePane(runId, focusedActive()),
    'pane.split.right': () => store().splitPane(runId, focusedActive(), 'row'),
    'pane.split.down': () => store().splitPane(runId, focusedActive(), 'column'),
    'pane.group.focus-other': () => store().focusOtherGroup(runId),
    'pane.sidebar.toggle': () => store().toggleSidebar(),
    'pane.open.transcript': () => store().openPane(runId, 'transcript', null),
    'pane.open.changes': () => store().openPane(runId, 'changes', null),
    'pane.open.sandbox': () => store().openPane(runId, 'sandbox', null),
    'pane.open.pull-request': () => store().openPane(runId, 'pull-request', null),
    'pane.open.sharing': () => {
      if (store().panel !== 'sharing') store().togglePanel('sharing')
    },
  })
}

/** The row under the header: rail, the sidebar panel when one is open, then the canvas. */
function HealWorkspace(props: {
  readonly rail: ReactNode
  readonly sidebar: ReactNode
  readonly children: ReactNode
}): ReactNode {
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {props.rail}
      {props.sidebar}
      <PaneFrame>{props.children}</PaneFrame>
    </div>
  )
}

function RetryButton(props: { readonly busy: boolean; readonly onRetry: () => void }): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={props.busy}
      onClick={props.onRetry}
      data-testid="heal-retry"
    >
      {props.busy ? (
        <AgentSpinningDots className={undefined} testId={undefined} variant={undefined} />
      ) : null}
      Retry
    </Button>
  )
}

function HealMessage(props: {
  readonly title: string
  readonly note: string | null
  /** An error the user has to know about, announced as one. */
  readonly alert: boolean
  readonly children: ReactNode
}): ReactNode {
  return (
    <div
      role={props.alert ? 'alert' : undefined}
      data-testid="heal-message"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-t border-canvas-border/70 px-6 text-center"
    >
      <div className="flex max-w-md flex-col gap-1">
        <p className="text-ui-sm font-medium">{props.title}</p>
        {props.note === null ? null : (
          <p className="text-ui-sm wrap-anywhere text-muted-foreground select-text">{props.note}</p>
        )}
      </div>
      {props.children}
    </div>
  )
}

const SKELETON_STAGES = [
  { heading: 'w-20', rows: ['w-3/5', 'w-2/5'] },
  { heading: 'w-24', rows: ['w-1/2', 'w-2/3'] },
  { heading: 'w-16', rows: ['w-2/5', 'w-1/3'] },
] as const

/** The canvas while the run loads: a tab strip and the outline of a transcript, never a spinner. */
function HealCanvasSkeleton(): ReactNode {
  return (
    <div
      aria-busy="true"
      aria-label="Loading heal"
      data-testid="heal-canvas-skeleton"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas"
    >
      <div className="flex h-9 shrink-0 items-center border-b border-canvas-border/70 px-3">
        <Skeleton className="h-3 w-20" />
      </div>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-4">
        {SKELETON_STAGES.map((stage) => (
          <div key={stage.heading} className="flex flex-col gap-2">
            <Skeleton className={cn('h-3', stage.heading)} />
            <div className="ml-5 flex flex-col gap-2 border-l border-border/35 pl-3">
              {stage.rows.map((width) => (
                <Skeleton key={width} className={cn('h-3', width)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
