import { useId, type ReactNode } from 'react'
import { AlertTriangle, FileDiff, FlaskConical, ShieldCheck } from 'lucide-react'
import { type FailureClassification } from '@adamant/desktop-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { type ReviewLimitationItem, type ReviewPacket } from '@/lib/heals/review-packet'
import { type HealPaneId } from '@/stores/heals/heal-view-store'

const HEADING_CLASS = 'text-ui-xs font-medium tracking-wide text-muted-foreground uppercase'

export function HealLimitationsBanner(props: {
  readonly limitations: readonly ReviewLimitationItem[]
  readonly failureClassification?: FailureClassification | null | undefined
  readonly compact?: boolean | undefined
}): ReactNode {
  const { limitations, failureClassification, compact = false } = props
  const salient = compact
    ? limitations.filter((item) => item.severity === 'critical' || item.severity === 'warning')
    : limitations

  if (salient.length === 0 && !failureClassification?.uncertain) return null

  const hasCritical = salient.some((item) => item.severity === 'critical')
  return (
    <div
      role={hasCritical ? 'alert' : 'status'}
      data-testid="heal-limitations-banner"
      className={
        hasCritical
          ? 'flex flex-col gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive'
          : 'flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground'
      }
    >
      <div className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        <span>
          {hasCritical
            ? 'Review blockers & incomplete verification detected'
            : 'Explicit limitations, skips & uncertainty disclosures'}
        </span>
      </div>
      <ul className="space-y-1">
        {salient.map((item) => (
          <li key={item.id} className="flex flex-wrap items-baseline gap-1.5">
            <Badge
              variant={
                item.severity === 'critical'
                  ? 'destructive'
                  : item.severity === 'warning'
                    ? 'warning'
                    : 'muted'
              }
              size="xs"
            >
              {item.label}
            </Badge>
            <span className="text-foreground/90">{item.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function HealValidationCountsStrip(props: {
  readonly validation: ReviewPacket['validationResults']
}): ReactNode {
  const { validation } = props
  const hasCounts =
    validation.total !== null ||
    validation.passed !== null ||
    validation.failed !== null ||
    validation.skipped !== null

  const durationLabel =
    validation.durationMs !== null
      ? validation.durationMs >= 1000
        ? `${(validation.durationMs / 1000).toFixed(1)}s`
        : `${validation.durationMs}ms`
      : null

  return (
    <div
      data-testid="heal-validation-counts-strip"
      className="flex flex-wrap items-center gap-1.5 text-ui-xs"
    >
      <Badge
        variant={
          validation.completeness === 'complete'
            ? 'success'
            : validation.completeness === 'partial'
              ? 'warning'
              : 'muted'
        }
        size="xs"
      >
        Completeness: {validation.completenessLabel}
      </Badge>
      <Badge variant="outline" size="xs">
        Provenance: {validation.provenanceLabel}
      </Badge>
      {hasCounts ? (
        <>
          <Badge variant="success" size="xs">
            Passed: {validation.passed ?? 0}
          </Badge>
          <Badge variant={(validation.failed ?? 0) > 0 ? 'destructive' : 'muted'} size="xs">
            Failed: {validation.failed ?? 0}
          </Badge>
          <Badge variant={(validation.skipped ?? 0) > 0 ? 'warning' : 'muted'} size="xs">
            Skipped: {validation.skipped ?? 0}
          </Badge>
          {validation.total !== null ? (
            <Badge variant="muted" size="xs">
              Total: {validation.total}
            </Badge>
          ) : null}
        </>
      ) : (
        <Badge variant="muted" size="xs">
          Test counts not recorded
        </Badge>
      )}
      {durationLabel ? (
        <Badge variant="muted" size="xs">
          Duration: {durationLabel}
        </Badge>
      ) : null}
    </div>
  )
}

interface HealReviewPacketViewProps {
  readonly packet: ReviewPacket
  readonly onOpenPane?: ((pane: HealPaneId, target?: string | null) => void) | undefined
}

export function HealReviewPacketView(props: HealReviewPacketViewProps): ReactNode {
  const { packet, onOpenPane } = props
  const baseId = useId()
  const {
    originalFailure,
    reproductionEvidence,
    candidateAttempts,
    patchDiff,
    validationResults,
    securityResults,
    limitations,
    finalPr,
    reviewStatus,
  } = packet

  return (
    <section
      aria-labelledby={`${baseId}-packet`}
      data-testid="heal-review-packet"
      className="flex flex-col gap-3 rounded-lg border border-border/60 bg-card/40 p-3.5 text-ui-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${baseId}-packet`} className={HEADING_CLASS}>
            Reviewer Evidence Packet
          </h3>
          <Badge variant={reviewStatus.awaitingHumanDecision ? 'warning' : 'muted'} size="xs">
            Status: {reviewStatus.statusLabel} (v{reviewStatus.runVersion})
          </Badge>
          <Badge variant="outline" size="xs">
            Cost: {reviewStatus.costLabel}
          </Badge>
          <Badge variant="muted" size="xs">
            {securityResults.policyLabel}
          </Badge>
        </div>
        {onOpenPane ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onOpenPane('changes', null)}
            >
              <FileDiff aria-hidden className="size-3.5" />
              Inspect patch diff
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onOpenPane('sandbox', null)}
            >
              <FlaskConical aria-hidden className="size-3.5" />
              Inspect validation &amp; attempts
            </Button>
          </div>
        ) : null}
      </div>

      <HealLimitationsBanner limitations={limitations} />

      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-background/50 p-2.5">
          <h4 className="font-medium text-foreground">Original Failure &amp; Reproduction</h4>
          <p className="text-muted-foreground">
            {originalFailure.repositoryLabel} · <code>{originalFailure.branch}</code> @{' '}
            <code>{originalFailure.shortSha}</code>
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant={
                reproductionEvidence.status === 'reproduced'
                  ? 'success'
                  : reproductionEvidence.status === 'not_reproduced'
                    ? 'destructive'
                    : 'warning'
              }
              size="xs"
            >
              {reproductionEvidence.label}
            </Badge>
            <Badge variant="outline" size="xs">
              Source: {reproductionEvidence.provenanceLabel}
            </Badge>
          </div>
          <p className="text-muted-foreground">{reproductionEvidence.note}</p>
          {originalFailure.triage?.parsedError ? (
            <p className="font-mono text-foreground">{originalFailure.triage.parsedError}</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-background/50 p-2.5">
          <h4 className="flex items-center gap-1.5 font-medium text-foreground">
            <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden />
            Security, Policy &amp; Patch Footprint
          </h4>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={patchDiff.withinBoundedLimits ? 'success' : 'warning'} size="xs">
              {patchDiff.fileCount} file(s) · +{patchDiff.addedLines} / -{patchDiff.removedLines}
            </Badge>
            <Badge
              variant={securityResults.protectedPathsClean ? 'success' : 'destructive'}
              size="xs"
            >
              {securityResults.protectedPathsClean
                ? 'Protected paths clean'
                : `${securityResults.protectedPathCount} protected file(s) modified`}
            </Badge>
            <Badge
              variant={securityResults.hasUntestedCandidate ? 'destructive' : 'muted'}
              size="xs"
            >
              {securityResults.hasUntestedCandidate
                ? 'Unverified candidate'
                : 'Auto-merge disabled'}
            </Badge>
          </div>
          {securityResults.provenanceNotes.map((note) => (
            <p key={note} className="text-muted-foreground">
              {note}
            </p>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5 rounded-md border border-border/50 bg-background/50 p-2.5">
        <h4 className="font-medium text-foreground">Validation &amp; Attempt Posture</h4>
        <HealValidationCountsStrip validation={validationResults} />
        <p className="text-muted-foreground">
          Attempts recorded: {candidateAttempts.length} · Worker recovery transitions:{' '}
          {reviewStatus.recoveryCount}
          {finalPr.present && finalPr.number !== null ? ` · Final PR #${finalPr.number}` : ''}
          {reviewStatus.latestDecision
            ? ` · Latest HITL decision: ${reviewStatus.latestDecision.action} (v${reviewStatus.latestDecision.runVersion})`
            : ' · No human review decision recorded yet'}
        </p>
      </div>
    </section>
  )
}
