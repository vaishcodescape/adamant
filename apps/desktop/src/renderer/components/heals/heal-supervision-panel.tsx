import { useState, type ReactNode } from 'react'
import { type Repository } from '@adamant/desktop-contract'
import { ChevronDown, ChevronRight, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDestructiveDialog } from '@/components/ui/confirm-destructive-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useOnlineStatus } from '@/hooks/api/use-activity'
import {
  useRunEscalateMutation,
  useRunHitlMutation,
  useRunResumeMutation,
  useRunStopMutation,
} from '@/hooks/api/use-runs'
import { HealLimitationsBanner } from '@/components/heals/heal-review-packet'
import { buildObservabilityDigest } from '@/lib/heals/observability'
import { type ReviewPacket } from '@/lib/heals/review-packet'
import {
  buildSupervisionOverview,
  describeControlError,
  formatUsageCostDisplay,
  getAvailableControls,
} from '@/lib/heals/supervision'
import { type RunDetail } from '@/types/workbench'

interface HealSupervisionPanelProps {
  readonly detail: RunDetail
  readonly repository: Pick<Repository, 'owner' | 'name'> | null | undefined
  readonly onRefresh: () => void
  readonly isRefreshing: boolean
  readonly reviewPacket?: ReviewPacket | undefined
}

type ConfirmAction =
  { kind: 'cancel' } | { kind: 'retry' } | { kind: 'approve' } | { kind: 'abort' } | null

type ReasonDialogKind = 'escalate' | 'request_changes' | null

export function HealSupervisionPanel(props: HealSupervisionPanelProps): ReactNode {
  const { detail, repository, onRefresh, isRefreshing, reviewPacket } = props
  const online = useOnlineStatus()
  const overview = buildSupervisionOverview(detail, repository)
  const controls = getAvailableControls(detail)
  const costDisplay = formatUsageCostDisplay(detail.usage)
  const obsDigest = buildObservabilityDigest(detail.observability)
  const salientLimitations =
    reviewPacket?.limitations.filter((item) => item.severity !== 'info') ?? []
  const latestDecision =
    reviewPacket?.reviewStatus.latestDecision ?? detail.hitlDecisions?.at(-1) ?? null

  const defaultExpanded =
    overview.escalationReason !== null ||
    overview.failureReason !== null ||
    overview.cancellationReason !== null ||
    overview.hasUntestedCandidate ||
    overview.recoveryCount > 0 ||
    Boolean(obsDigest?.failureCategoryLabel) ||
    obsDigest?.completenessLabel === 'Partial'

  const [expanded, setExpanded] = useState(defaultExpanded)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null)
  const [reasonDialog, setReasonDialog] = useState<ReasonDialogKind>(null)
  const [reasonText, setReasonText] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  const stopMutation = useRunStopMutation()
  const resumeMutation = useRunResumeMutation()
  const escalateMutation = useRunEscalateMutation()
  const hitlMutation = useRunHitlMutation()

  const anyPending =
    stopMutation.isPending ||
    resumeMutation.isPending ||
    escalateMutation.isPending ||
    hitlMutation.isPending

  const clearFeedback = () => {
    setActionError(null)
    setActionSuccess(null)
  }

  const runConfirmedAction = async () => {
    if (confirmAction === null || anyPending) return
    clearFeedback()
    const runId = detail.run.id
    const expectedVersion = detail.run.version
    try {
      if (confirmAction.kind === 'cancel') {
        const res = await stopMutation.mutateAsync({ runId, expectedVersion })
        setActionSuccess(
          res.status === 'aborted' ? 'Run cancelled cleanly.' : `Run is currently '${res.status}'.`,
        )
      } else if (confirmAction.kind === 'retry') {
        const res = await resumeMutation.mutateAsync({ runId, expectedVersion })
        setActionSuccess(`Run queued at version ${res.version}.`)
      } else if (confirmAction.kind === 'approve') {
        await hitlMutation.mutateAsync({ runId, action: 'approve', expectedVersion })
        setActionSuccess('Approval recorded and merge queued.')
      } else if (confirmAction.kind === 'abort') {
        await hitlMutation.mutateAsync({ runId, action: 'abort', expectedVersion })
        setActionSuccess('Run aborted by maintainer decision.')
      }
      setConfirmAction(null)
    } catch (error) {
      setActionError(describeControlError(error))
      setConfirmAction(null)
    }
  }

  const submitReasonDialog = async () => {
    if (reasonDialog === null || anyPending) return
    const trimmed = reasonText.trim()
    if (reasonDialog === 'escalate' && trimmed.length === 0) return
    clearFeedback()
    const runId = detail.run.id
    const expectedVersion = detail.run.version
    try {
      if (reasonDialog === 'escalate') {
        await escalateMutation.mutateAsync({ runId, reason: trimmed, expectedVersion })
        setActionSuccess('Run escalated to maintainer review.')
      } else {
        await hitlMutation.mutateAsync({
          runId,
          action: 'request_changes',
          ...(trimmed.length > 0 ? { reason: trimmed } : {}),
          expectedVersion,
        })
        setActionSuccess('Requested changes recorded in the decision ledger.')
      }
      setReasonDialog(null)
      setReasonText('')
    } catch (error) {
      setActionError(describeControlError(error))
      setReasonDialog(null)
    }
  }

  return (
    <section
      aria-label="Run supervision"
      data-testid="heal-supervision-panel"
      className="flex shrink-0 flex-col border-b border-border/70 bg-background/60 px-4 py-2 text-ui-xs"
    >
      {!online ? (
        <div
          role="status"
          data-testid="heal-offline-banner"
          className="mb-2 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-1.5 text-warning-foreground"
        >
          <WifiOff className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            Connection lost. Backend execution continues independently and will not cancel on
            disconnect; run state refreshes automatically when reconnected.
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? (
            <ChevronDown className="size-3.5" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5" aria-hidden />
          )}
          <span>Overview &amp; Costs</span>
        </button>

        <Badge variant="muted" size="xs">
          ID {overview.runId.slice(0, 8)} · v{detail.run.version}
        </Badge>
        <Badge variant="muted" size="xs">
          Attempts: {overview.attempts}
        </Badge>
        <Badge variant="muted" size="xs">
          Duration: {overview.durationLabel}
        </Badge>
        <Badge variant={overview.recoveryCount > 0 ? 'warning' : 'muted'} size="xs">
          Recoveries: {overview.recoveryCount}
        </Badge>
        <Badge
          variant={
            detail.worker?.state === 'active'
              ? 'info'
              : detail.worker?.state === 'expired'
                ? 'warning'
                : 'muted'
          }
          size="xs"
        >
          Worker: {overview.workerStateLabel}
        </Badge>
        <Badge variant="muted" size="xs">
          Cost: {costDisplay.label}
        </Badge>
        {obsDigest && obsDigest.completenessLabel !== 'Unknown' ? (
          <Badge variant={obsDigest.completenessVariant} size="xs">
            Validation: {obsDigest.completenessLabel}
          </Badge>
        ) : null}
        {obsDigest?.failureCategoryLabel ? (
          <Badge variant={obsDigest.failureUncertain ? 'warning' : 'destructive'} size="xs">
            Failure: {obsDigest.failureCategoryLabel}
          </Badge>
        ) : null}
        {overview.hasUntestedCandidate ? (
          <Badge variant="warning" size="xs">
            Untested candidate
          </Badge>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {controls.canCancel ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={anyPending}
              onClick={() => {
                clearFeedback()
                setConfirmAction({ kind: 'cancel' })
              }}
            >
              Cancel
            </Button>
          ) : null}
          {controls.canEscalate ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={anyPending}
              onClick={() => {
                clearFeedback()
                setReasonText('')
                setReasonDialog('escalate')
              }}
            >
              Escalate
            </Button>
          ) : null}
          {controls.canRetry ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={anyPending}
              onClick={() => {
                clearFeedback()
                setConfirmAction({ kind: 'retry' })
              }}
            >
              Retry
            </Button>
          ) : null}
          {controls.canApprove ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={anyPending}
              onClick={() => {
                clearFeedback()
                setConfirmAction({ kind: 'approve' })
              }}
            >
              Approve &amp; Merge
            </Button>
          ) : null}
          {controls.canDecideHitl ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={anyPending}
                onClick={() => {
                  clearFeedback()
                  setReasonText('')
                  setReasonDialog('request_changes')
                }}
              >
                Request changes
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={anyPending}
                onClick={() => {
                  clearFeedback()
                  setConfirmAction({ kind: 'abort' })
                }}
              >
                Abort
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isRefreshing}
            onClick={onRefresh}
            aria-label="Refresh run supervision"
          >
            <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden />
          </Button>
        </div>
      </div>

      {actionError !== null ? (
        <div
          role="alert"
          data-testid="heal-control-error"
          className="mt-2 flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-destructive"
        >
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{actionError}</span>
          <Button type="button" size="xs" variant="outline" onClick={onRefresh}>
            Refresh state
          </Button>
        </div>
      ) : null}

      {actionSuccess !== null ? (
        <div
          role="status"
          data-testid="heal-control-status"
          className="mt-2 rounded-md border border-success/30 bg-success/10 px-3 py-1 text-success-foreground"
        >
          {actionSuccess}
        </div>
      ) : null}

      {reviewPacket ? (
        <div className="mt-2">
          <HealLimitationsBanner
            compact
            limitations={reviewPacket.limitations}
            failureClassification={detail.observability?.failureClassification}
          />
        </div>
      ) : null}

      {latestDecision || controls.canDecideHitl ? (
        <div
          data-testid="heal-review-audit-summary"
          className="mt-1.5 flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground"
        >
          {latestDecision ? (
            <span>
              Latest HITL decision:{' '}
              <strong className="font-medium text-foreground">{latestDecision.action}</strong> by{' '}
              <code>{latestDecision.decidedByUserId.slice(0, 8)}</code> at v
              {latestDecision.runVersion}
              {latestDecision.reason ? ` — "${latestDecision.reason}"` : ''}
            </span>
          ) : (
            <span>
              Awaiting authorized human review (v{detail.run.version}): choose Approve &amp; Merge,
              Request changes, or Abort.
            </span>
          )}
        </div>
      ) : null}

      {expanded ? (
        <div
          data-testid="heal-supervision-details"
          className="mt-2 grid gap-3 border-t border-border/50 pt-2 md:grid-cols-3"
        >
          <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
            <h3 className="font-medium text-foreground">Run overview</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
              <dt>Repository</dt>
              <dd className="truncate text-foreground">{overview.repositoryLabel}</dd>
              <dt>Run ID</dt>
              <dd className="truncate font-mono text-foreground">{overview.runId}</dd>
              <dt>Source SHA</dt>
              <dd className="font-mono text-foreground">{overview.shortSha}</dd>
              <dt>Branch</dt>
              <dd className="truncate font-mono text-foreground">{detail.run.targetBranch}</dd>
              <dt>Execution</dt>
              <dd className="text-foreground">{overview.executionLabel}</dd>
              <dt>Worker lease</dt>
              <dd className="truncate text-foreground">
                {overview.leaseDetail ?? overview.workerStateLabel}
              </dd>
            </dl>
          </div>

          <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
            <h3 className="font-medium text-foreground">State &amp; Escalation Notes</h3>
            {overview.escalationReason ? (
              <p className="text-warning-foreground">
                <span className="font-medium">Escalated:</span> {overview.escalationReason}
              </p>
            ) : null}
            {overview.cancellationReason ? (
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Cancelled:</span>{' '}
                {overview.cancellationReason}
              </p>
            ) : null}
            {overview.failureReason ? (
              <p className="text-destructive">
                <span className="font-medium">Failure:</span> {overview.failureReason}
              </p>
            ) : null}
            {overview.escalationReason === null &&
            overview.cancellationReason === null &&
            overview.failureReason === null ? (
              <p className="text-muted-foreground">
                No escalation, cancellation, or error reason recorded for this run.
              </p>
            ) : null}
            {overview.evidenceSummary?.untestedNote ? (
              <p className="text-warning-foreground">{overview.evidenceSummary.untestedNote}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
            <h3 className="font-medium text-foreground">Tokens, Tools &amp; Cost</h3>
            {detail.usage ? (
              <>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                  <dt>Cost</dt>
                  <dd className="font-medium text-foreground">{costDisplay.label}</dd>
                  <dt>Requests</dt>
                  <dd className="tabular-nums text-foreground">{detail.usage.totals.requests}</dd>
                  <dt>Tokens (in / out)</dt>
                  <dd className="tabular-nums text-foreground">
                    {detail.usage.totals.inputTokens.toLocaleString()} /{' '}
                    {detail.usage.totals.outputTokens.toLocaleString()}
                    {detail.usage.totals.cachedTokens > 0
                      ? ` (${detail.usage.totals.cachedTokens.toLocaleString()} cached)`
                      : ''}
                  </dd>
                  <dt>Tool calls</dt>
                  <dd className="tabular-nums text-foreground">
                    {detail.usage.tools.totalCalls}
                    {detail.usage.tools.failedCalls > 0
                      ? ` (${detail.usage.tools.failedCalls} failed)`
                      : ''}
                  </dd>
                </dl>
                {detail.usage.models.length > 0 ? (
                  <p className="truncate text-muted-foreground">
                    Models:{' '}
                    {detail.usage.models
                      .map((m) => `${m.provider}${m.model ? `/${m.model}` : ''}`)
                      .join(', ')}
                  </p>
                ) : null}
                <p className="text-muted-foreground">{costDisplay.detail}</p>
              </>
            ) : (
              <p className="text-muted-foreground">{costDisplay.detail}</p>
            )}
          </div>

          {obsDigest ? (
            <div
              data-testid="heal-observability-panel"
              className="grid gap-3 md:col-span-3 md:grid-cols-3"
            >
              <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
                <h3 className="font-medium text-foreground">Trace &amp; Failure</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                  <dt>Correlation</dt>
                  <dd className="truncate font-mono text-foreground">
                    {obsDigest.correlationId ?? 'None'}
                  </dd>
                  <dt>Failure class</dt>
                  <dd className="text-foreground">{obsDigest.failureCategoryLabel ?? 'None'}</dd>
                  <dt>Model retries</dt>
                  <dd className="tabular-nums text-foreground">
                    {obsDigest.modelRetries}
                    {obsDigest.modelFailureClass ? ` (${obsDigest.modelFailureClass})` : ''}
                  </dd>
                  <dt>Lease events</dt>
                  <dd className="truncate text-foreground">
                    {obsDigest.latestLeaseLabel ?? `${obsDigest.leaseCount} recorded`}
                  </dd>
                </dl>
                {obsDigest.failureSummary ? (
                  <p className="text-muted-foreground">{obsDigest.failureSummary}</p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
                <h3 className="font-medium text-foreground">Validation Coverage</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                  <dt>Completeness</dt>
                  <dd className="text-foreground">{obsDigest.completenessLabel}</dd>
                  <dt>Tests</dt>
                  <dd className="tabular-nums text-foreground">
                    {obsDigest.validationCountsLabel}
                  </dd>
                  <dt>Stages</dt>
                  <dd className="truncate text-foreground">{obsDigest.validationStagesLabel}</dd>
                  {obsDigest.validationEnvironment ? (
                    <>
                      <dt>Environment</dt>
                      <dd className="truncate font-mono text-foreground">
                        {obsDigest.validationEnvironment}
                        {obsDigest.validationDurationLabel
                          ? ` (${obsDigest.validationDurationLabel})`
                          : ''}
                      </dd>
                    </>
                  ) : null}
                </dl>
                {obsDigest.validationFailureSummary ? (
                  <p className="text-destructive">{obsDigest.validationFailureSummary}</p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/50 p-2.5">
                <h3 className="font-medium text-foreground">
                  Git, PR &amp; Timeline ({obsDigest.recordedCount} recorded /{' '}
                  {obsDigest.inferredCount} inferred)
                </h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
                  <dt>Git</dt>
                  <dd className="truncate text-foreground">{obsDigest.gitStepLabel}</dd>
                  {obsDigest.gitPrLabel ? (
                    <>
                      <dt>Publication</dt>
                      <dd className="text-foreground">{obsDigest.gitPrLabel}</dd>
                    </>
                  ) : null}
                </dl>
                {obsDigest.recentTimeline.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {obsDigest.recentTimeline.map((entry) => (
                      <li key={entry.id} className="truncate">
                        <span className="font-mono text-foreground">
                          [{entry.provenance === 'recorded_event' ? 'Recorded' : 'Inferred'}]
                        </span>{' '}
                        {entry.canonicalType}: {entry.summary}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">No canonical timeline entries yet.</p>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <ConfirmDestructiveDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !anyPending) setConfirmAction(null)
        }}
        title={
          confirmAction?.kind === 'cancel'
            ? 'Cancel active heal run?'
            : confirmAction?.kind === 'retry'
              ? 'Retry this heal run?'
              : confirmAction?.kind === 'approve'
                ? 'Approve and queue pull request merge?'
                : 'Abort pull request review?'
        }
        description={
          confirmAction?.kind === 'cancel'
            ? 'Stopping this run prevents any further repair steps, pushes, or pull request updates.'
            : confirmAction?.kind === 'retry'
              ? 'Re-queueing preserves existing attempt history and resumes from the persisted run record.'
              : confirmAction?.kind === 'approve'
                ? 'This records an immutable HITL approval in the ledger and queues the merge worker.'
                : 'Aborting marks this run aborted and invalidates any pending approval.'
        }
        cascadeSummary={null}
        actionLabel={
          confirmAction?.kind === 'cancel'
            ? 'Cancel run'
            : confirmAction?.kind === 'retry'
              ? 'Retry run'
              : confirmAction?.kind === 'approve'
                ? 'Approve & Merge'
                : 'Abort run'
        }
        isPending={anyPending}
        blockedReason={null}
        onConfirm={() => void runConfirmedAction()}
      >
        {confirmAction?.kind === 'approve' ? (
          <div
            data-testid="hitl-approve-audit-context"
            className="flex flex-col gap-2 border-t border-border/50 px-5 py-3 text-ui-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {detail.prPublication ? (
                <Badge variant="outline" size="xs">
                  PR #{detail.prPublication.number}
                </Badge>
              ) : null}
              <Badge variant="muted" size="xs">
                Version v{detail.run.version}
              </Badge>
              {detail.prPublication?.headSha ? (
                <Badge variant="muted" size="xs">
                  Head {detail.prPublication.headSha.slice(0, 7)}
                </Badge>
              ) : null}
            </div>
            {salientLimitations.length > 0 ? (
              <div
                role="alert"
                data-testid="hitl-approve-warnings"
                className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 p-2 text-warning-foreground"
              >
                <span className="font-medium">Active verification warnings before approving:</span>
                <ul className="list-disc space-y-0.5 pl-4">
                  {salientLimitations.map((item) => (
                    <li key={item.id}>
                      {item.label}: {item.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-muted-foreground">
                Sandbox checks passed without detected critical warnings. Explicit confirmation is
                still required.
              </p>
            )}
          </div>
        ) : null}
      </ConfirmDestructiveDialog>

      <Dialog
        open={reasonDialog !== null}
        onOpenChange={(open) => {
          if (!open && !anyPending) setReasonDialog(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {reasonDialog === 'escalate'
                ? 'Escalate run to maintainer review'
                : 'Request changes on candidate fix'}
            </DialogTitle>
            <DialogDescription>
              {reasonDialog === 'escalate'
                ? 'Moves this run to awaiting_hitl, clears active worker leases, and records an auditable escalation reason.'
                : 'Records reviewer feedback in the immutable HITL ledger and invalidates prior active approvals.'}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={reasonText}
            onChange={(event) => setReasonText(event.target.value)}
            placeholder={
              reasonDialog === 'escalate'
                ? 'Required: explain why manual review is needed...'
                : 'Optional feedback for the candidate patch...'
            }
            maxLength={2000}
            rows={4}
            aria-label={reasonDialog === 'escalate' ? 'Escalation reason' : 'Feedback reason'}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={anyPending}
              onClick={() => setReasonDialog(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={
                anyPending || (reasonDialog === 'escalate' && reasonText.trim().length === 0)
              }
              onClick={() => void submitReasonDialog()}
            >
              {reasonDialog === 'escalate' ? 'Escalate run' : 'Submit feedback'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
