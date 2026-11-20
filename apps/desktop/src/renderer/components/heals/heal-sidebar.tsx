import { useMemo, type ReactNode } from 'react'
import {
  HealDuration,
  HealLiveElapsed,
  HealStageGlyph,
  SandboxVerdictPill,
} from '@/components/heals/heal-glyphs'
import { HealDeployPanel } from '@/components/heals/heal-deploy-panel'
import { HEAL_PANEL_META } from '@/components/heals/heal-panels'
import { HEAL_STATUS_LABEL, SANDBOX_VERDICT_LABEL } from '@/components/heals/heal-status'
import {
  pullRequestStateLabel,
  shortSha,
  type HealStageSummary,
  type HealTimeline,
} from '@/components/heals/heal-timeline'
import { SharingPanel, type SharingViewer } from '@/components/workspace-shell/sharing-panel'
import { healSummaryMarkdown } from '@/components/workspace-shell/sharing-summary'
import { ShellSidebar } from '@/components/workspace-shell/shell-sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { deployJourneyOf } from '@/lib/heals/deploy-journey'
import { cn } from '@/lib/utils'
import { healTitle, useRepositoryEntry } from '@/stores/heals/heal-directory-store'
import { useHealViewStore, type HealPanelId } from '@/stores/heals/heal-view-store'
import { type RunDetail } from '@/types/workbench'

interface HealSidebarProps {
  /** The surface's `useId`, which scopes the id the rail's tab points at. */
  readonly scopeId: string
  readonly runId: string
  readonly panel: HealPanelId
  /** Null while the run is loading or could not be read. */
  readonly detail: RunDetail | null
  readonly timeline: HealTimeline | null
  readonly loading: boolean
}

const ROW_CLASS =
  'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-sm transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring active:press-scrim'
const EMPTY_CLASS = 'px-2 py-6 text-center text-ui-sm text-muted-foreground'
const STAT_CLASS = 'shrink-0 text-ui-xs font-medium tabular-nums'

/**
 * The panel the rail has open: a header and rows, each row opening the pane that shows it in
 * full. It scrolls on its own, so a long file list never moves the canvas.
 */
export function HealSidebar(props: HealSidebarProps): ReactNode {
  const { panel, detail, timeline, runId } = props
  const meta = HEAL_PANEL_META[panel]
  return (
    <ShellSidebar
      scopeId={props.scopeId}
      testId="heal"
      panel={panel}
      title={meta.title}
      icon={meta.icon}
      summary={detail === null ? null : <PanelSummary panel={panel} detail={detail} />}
      actions={null}
      scrolls
      header
    >
      {detail === null || timeline === null ? (
        props.loading ? (
          <SidebarSkeleton />
        ) : (
          <p className={EMPTY_CLASS}>Nothing to show.</p>
        )
      ) : (
        <PanelBody panel={panel} runId={runId} detail={detail} timeline={timeline} />
      )}
    </ShellSidebar>
  )
}

function SidebarSkeleton(): ReactNode {
  return (
    <div aria-hidden data-testid="heal-sidebar-skeleton" className="flex flex-col gap-0.5">
      {['w-24', 'w-32', 'w-20', 'w-28'].map((width) => (
        <div key={width} className="flex h-8 items-center gap-2 px-2">
          <Skeleton className="size-3.5 shrink-0 rounded-full" />
          <Skeleton className={cn('h-3', width)} />
        </div>
      ))}
    </div>
  )
}

/** The header's right-hand reading: the totals of what the panel lists. */
function PanelSummary(props: {
  readonly panel: HealPanelId
  readonly detail: RunDetail
}): ReactNode {
  const { detail } = props
  if (props.panel === 'changes' && detail.latestPatch !== null) {
    const files = detail.latestPatch.files
    if (files.length === 0) return null
    return (
      <span className="flex shrink-0 items-center gap-1">
        <span className={cn(STAT_CLASS, 'text-success')}>
          +{files.reduce((sum, file) => sum + file.additions, 0)}
        </span>
        <span className={cn(STAT_CLASS, 'text-destructive')}>
          −{files.reduce((sum, file) => sum + file.deletions, 0)}
        </span>
      </span>
    )
  }
  if (props.panel === 'sandbox' && detail.sandboxResults.length > 0) {
    return (
      <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
        {detail.sandboxResults.length}
      </span>
    )
  }
  return null
}

function PanelBody(props: {
  readonly panel: HealPanelId
  readonly runId: string
  readonly detail: RunDetail
  readonly timeline: HealTimeline
}): ReactNode {
  switch (props.panel) {
    case 'timeline':
      return <TimelinePanel runId={props.runId} timeline={props.timeline} />
    case 'changes':
      return <ChangesPanel runId={props.runId} detail={props.detail} />
    case 'sandbox':
      return <SandboxPanel runId={props.runId} detail={props.detail} />
    case 'pull-request':
      return <PullRequestPanel runId={props.runId} detail={props.detail} />
    case 'deploy':
      return <DeployPanel detail={props.detail} />
    case 'sharing':
      return <HealSharingPanel detail={props.detail} />
  }
}

/** A CD heal's deploy, read from its audit trail. Other heals never reach here. */
function DeployPanel(props: { readonly detail: RunDetail }): ReactNode {
  const { detail } = props
  const repository = useRepositoryEntry(detail.run.repositoryId)
  const journey = useMemo(() => deployJourneyOf(detail), [detail])
  if (journey === null) return <p className={EMPTY_CLASS}>This heal is not a deploy.</p>
  return (
    <HealDeployPanel
      journey={journey}
      repository={repository === null ? null : `${repository.owner}/${repository.name}`}
      branch={detail.run.targetBranch}
    />
  )
}

/**
 * Who can see a heal: the person signed in here, and, once there is a pull request, anyone who
 * can see it on GitHub. That is all of it; Adamant has no way to share a heal yet.
 */
function HealSharingPanel(props: { readonly detail: RunDetail }): ReactNode {
  const { detail } = props
  const repository = useRepositoryEntry(detail.run.repositoryId)
  const slug = repository === null ? null : `${repository.owner}/${repository.name}`
  const pullRequest = detail.prPublication
  const viewers: SharingViewer[] = [
    { id: 'you', name: 'You', note: 'Signed in on this computer.', you: true },
  ]
  if (pullRequest !== null) {
    viewers.push({
      id: 'github',
      name: 'People who can see the pull request',
      note: `Anyone with access to ${slug ?? 'the repository'} on GitHub sees #${String(pullRequest.number)}, its diff and its checks.`,
      you: false,
    })
  }
  const link =
    pullRequest !== null
      ? { kind: 'pull request', url: pullRequest.url }
      : slug !== null
        ? { kind: 'repository', url: `https://github.com/${slug}` }
        : null
  return (
    <SharingPanel
      testId="heal"
      viewers={viewers}
      link={link}
      noLinkNote="There is no pull request or repository link for this heal yet."
      summaryOf="this heal"
      summary={() =>
        healSummaryMarkdown({
          title: healTitle(repository?.name ?? null, detail.run.sourceSha),
          status: HEAL_STATUS_LABEL[detail.run.status],
          repository: slug,
          sourceSha: detail.run.sourceSha,
          branch: detail.run.targetBranch,
          pullRequest,
          files: detail.latestPatch?.files ?? [],
          sandbox: detail.sandboxResults.map((result) => ({
            attempt: result.attempt,
            verdict: SANDBOX_VERDICT_LABEL[result.verdict],
          })),
        })
      }
    />
  )
}

function TimelinePanel(props: {
  readonly runId: string
  readonly timeline: HealTimeline
}): ReactNode {
  const { timeline, runId } = props
  const openPane = useHealViewStore((state) => state.openPane)
  return (
    <ol data-testid="heal-timeline-panel" className="flex flex-col gap-0.5">
      {timeline.stages.map((stage) => (
        <li key={stage.stage}>
          <button
            type="button"
            data-testid={`heal-stage-${String(stage.stage)}`}
            data-state={stage.state}
            onClick={() => openPane(runId, 'transcript', stage.groupKey)}
            className={ROW_CLASS}
          >
            <HealStageGlyph state={stage.state} />
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                (stage.state === 'waiting' || stage.state === 'skipped') && 'text-muted-foreground',
              )}
            >
              {stage.title}
            </span>
            <StageTime stage={stage} timeline={timeline} />
          </button>
        </li>
      ))}
    </ol>
  )
}

/** How long a stage took, or how long it has been running. */
function StageTime(props: {
  readonly stage: HealStageSummary
  readonly timeline: HealTimeline
}): ReactNode {
  const { stage, timeline } = props
  const working = timeline.working
  if (
    stage.state === 'running' &&
    working !== null &&
    working.since !== null &&
    working.groupKey === stage.groupKey
  ) {
    return <HealLiveElapsed since={working.since} />
  }
  return <HealDuration durationMs={stage.durationMs} />
}

function ChangesPanel(props: { readonly runId: string; readonly detail: RunDetail }): ReactNode {
  const openPane = useHealViewStore((state) => state.openPane)
  const files = props.detail.latestPatch?.files ?? []
  if (files.length === 0) return <p className={EMPTY_CLASS}>No patch yet</p>
  return (
    <ul data-testid="heal-changes-panel" className="flex flex-col gap-0.5">
      {files.map((file) => (
        <li key={file.path}>
          <button
            type="button"
            aria-label={`${file.path}, ${String(file.additions)} added, ${String(file.deletions)} removed`}
            onClick={() => openPane(props.runId, 'changes', file.path)}
            className={ROW_CLASS}
          >
            <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs">
              {file.path}
            </StartTruncatedText>
            <span className={cn(STAT_CLASS, 'text-success')}>+{file.additions}</span>
            <span className={cn(STAT_CLASS, 'text-destructive')}>−{file.deletions}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function SandboxPanel(props: { readonly runId: string; readonly detail: RunDetail }): ReactNode {
  const openPane = useHealViewStore((state) => state.openPane)
  const results = props.detail.sandboxResults
  if (results.length === 0) return <p className={EMPTY_CLASS}>No sandbox runs yet</p>
  return (
    <ul data-testid="heal-sandbox-panel" className="flex flex-col gap-0.5">
      {results.map((result) => (
        // Attempt numbers repeat when the worker reruns one, so the time is part of the key.
        <li key={`${String(result.attempt)}-${result.createdAt}`}>
          <button
            type="button"
            onClick={() => openPane(props.runId, 'sandbox', null)}
            className={ROW_CLASS}
          >
            <span className="min-w-0 flex-1 truncate">Attempt {result.attempt}</span>
            <SandboxVerdictPill verdict={result.verdict} />
            <HealDuration durationMs={result.durationMs} />
          </button>
        </li>
      ))}
    </ul>
  )
}

function PullRequestPanel(props: {
  readonly runId: string
  readonly detail: RunDetail
}): ReactNode {
  const openPane = useHealViewStore((state) => state.openPane)
  const { prPublication, run } = props.detail
  if (prPublication === null) return <p className={EMPTY_CLASS}>No pull request yet</p>
  return (
    <button
      type="button"
      data-testid="heal-pull-request-panel"
      onClick={() => openPane(props.runId, 'pull-request', null)}
      className={cn(ROW_CLASS, 'flex-col items-stretch gap-0.5 py-1.5')}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-medium tabular-nums">#{prPublication.number}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {pullRequestStateLabel(run.status)}
        </span>
      </span>
      {prPublication.headSha === null ? null : (
        <span className="truncate font-mono text-code-xs text-muted-foreground">
          {shortSha(prPublication.headSha)}
        </span>
      )}
    </button>
  )
}
