import { useId, type ReactNode } from 'react'
import {
  type FailureClassification,
  type HitlDecisionRecord,
  type PatchAttemptSummary,
  type RunEvidenceSummary,
  type RunTriageEvidence,
  type SandboxResult,
} from '@adamant/desktop-contract'
import { HealDuration, HealEventTime, SandboxVerdictPill } from '@/components/heals/heal-glyphs'
import {
  HealLimitationsBanner,
  HealValidationCountsStrip,
} from '@/components/heals/heal-review-packet'
import { Badge } from '@/components/ui/badge'
import {
  type ReviewCorrelatedAttempt,
  type ReviewLimitationItem,
  type ReviewPacket,
} from '@/lib/heals/review-packet'

interface HealSandboxPaneProps {
  /** Oldest first, as the API returns them. */
  readonly results: ReadonlyArray<SandboxResult>
  readonly triage?: RunTriageEvidence | null | undefined
  readonly patchAttempts?: ReadonlyArray<PatchAttemptSummary> | undefined
  readonly hitlDecisions?: ReadonlyArray<HitlDecisionRecord> | undefined
  readonly evidenceSummary?: RunEvidenceSummary | undefined
  readonly validation?: ReviewPacket['validationResults'] | undefined
  readonly correlatedAttempts?: readonly ReviewCorrelatedAttempt[] | undefined
  readonly recoveryCount?: number | undefined
  readonly limitations?: readonly ReviewLimitationItem[] | undefined
  readonly failureClassification?: FailureClassification | null | undefined
}

const HEADING_CLASS = 'text-ui-xs font-medium tracking-wide text-muted-foreground uppercase'

/** What the sandbox, triage, patch history, and decision ledger recorded about each attempt. */
export function HealSandboxPane(props: HealSandboxPaneProps): ReactNode {
  const {
    results,
    triage,
    patchAttempts,
    hitlDecisions,
    evidenceSummary,
    validation,
    correlatedAttempts,
    recoveryCount = 0,
    limitations,
    failureClassification,
  } = props
  const headingId = useId()
  const hasAnyEvidence =
    results.length > 0 ||
    (triage !== null && triage !== undefined) ||
    (patchAttempts?.length ?? 0) > 0 ||
    (hitlDecisions?.length ?? 0) > 0 ||
    evidenceSummary !== undefined ||
    validation !== undefined ||
    (correlatedAttempts?.length ?? 0) > 0 ||
    (limitations?.length ?? 0) > 0

  if (!hasAnyEvidence) {
    return (
      <div
        data-testid="heal-sandbox-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-ui-sm font-medium">No sandbox runs yet</p>
        <p className="text-ui-xs text-muted-foreground">
          Each patch is run against the failing checks here before a pull request is opened.
        </p>
      </div>
    )
  }
  return (
    <div data-testid="heal-sandbox" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-4">
        {limitations || failureClassification ? (
          <HealLimitationsBanner
            limitations={limitations ?? []}
            failureClassification={failureClassification}
          />
        ) : null}
        {validation ? (
          <section
            aria-labelledby={`${headingId}-validation`}
            data-testid="heal-validation-detail"
            className="flex flex-col gap-2"
          >
            <h2 id={`${headingId}-validation`} className={HEADING_CLASS}>
              Validation detail &amp; environment
            </h2>
            <div className="flex flex-col gap-2 rounded-md border border-border/50 bg-card/40 p-3 text-ui-xs">
              <HealValidationCountsStrip validation={validation} />
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted-foreground">
                <dt>Validation stages</dt>
                <dd className="font-mono text-foreground">
                  {validation.stages.length > 0
                    ? validation.stages.join(' -> ')
                    : 'No stages recorded'}
                </dd>
                <dt>Environment</dt>
                <dd className="font-mono text-foreground">
                  {validation.environment ?? 'Unrecorded'}
                </dd>
                <dt>Executed checks</dt>
                <dd className="font-mono text-foreground">
                  {validation.testedChecks.length > 0
                    ? validation.testedChecks.join(', ')
                    : 'None recorded'}
                </dd>
              </dl>
              {validation.failureSummary ? (
                <pre
                  data-testid="heal-validation-failure-log"
                  className="overflow-x-auto rounded bg-destructive/10 p-2 font-mono text-ui-xs text-destructive"
                >
                  {validation.failureSummary}
                </pre>
              ) : null}
            </div>
          </section>
        ) : null}
        {evidenceSummary ? (
          <section aria-labelledby={`${headingId}-coverage`} className="flex flex-col gap-2">
            <h2 id={`${headingId}-coverage`} className={HEADING_CLASS}>
              Verification coverage &amp; uncertainty
            </h2>
            <div className="flex flex-col gap-1.5 rounded-md border border-border/50 bg-card/40 p-3 text-ui-xs">
              <div>
                <span className="font-medium text-foreground">Tested checks: </span>
                {evidenceSummary.testedChecks.length > 0 ? (
                  <span className="font-mono text-muted-foreground">
                    {evidenceSummary.testedChecks.join(', ')}
                  </span>
                ) : (
                  <span className="text-muted-foreground">None recorded</span>
                )}
              </div>
              {evidenceSummary.untestedNote ? (
                <p className="text-warning-foreground">
                  <span className="font-medium">Untested: </span>
                  {evidenceSummary.untestedNote}
                </p>
              ) : null}
              {evidenceSummary.uncertainItems.map((item) => (
                <p key={item} className="text-muted-foreground">
                  <span className="font-medium text-foreground">Uncertain: </span>
                  {item}
                </p>
              ))}
              {evidenceSummary.limitations.map((item) => (
                <p key={item} className="text-muted-foreground">
                  <span className="font-medium text-foreground">Limitation: </span>
                  {item}
                </p>
              ))}
            </div>
          </section>
        ) : null}

        {triage ? (
          <section aria-labelledby={`${headingId}-triage`} className="flex flex-col gap-1.5">
            <h2 id={`${headingId}-triage`} className={HEADING_CLASS}>
              Baseline failure triage
            </h2>
            <div className="flex flex-col gap-1 rounded-md border border-border/50 bg-card/40 p-3 text-ui-xs">
              <div className="flex flex-wrap items-center gap-2">
                {triage.category ? (
                  <Badge variant="muted" size="xs">
                    {triage.category}
                  </Badge>
                ) : null}
                {triage.reasonCode ? (
                  <Badge variant="muted" size="xs">
                    {triage.reasonCode}
                  </Badge>
                ) : null}
                {triage.filePath ? (
                  <span className="font-mono text-foreground">
                    {triage.filePath}
                    {triage.lineNumber !== null ? `:${triage.lineNumber}` : ''}
                  </span>
                ) : null}
              </div>
              {triage.parsedError ? (
                <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-2 font-mono text-ui-xs text-foreground">
                  {triage.parsedError}
                </pre>
              ) : null}
              {triage.failingTests.length > 0 ? (
                <p className="text-muted-foreground">
                  Failing tests: {triage.failingTests.join(', ')}
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        {correlatedAttempts && correlatedAttempts.length > 0 ? (
          <section
            aria-labelledby={`${headingId}-correlated`}
            data-testid="heal-attempt-history"
            className="flex flex-col gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={`${headingId}-correlated`} className={HEADING_CLASS}>
                Attempt progression ({correlatedAttempts.length})
              </h2>
              {recoveryCount > 0 ? (
                <Badge variant="warning" size="xs">
                  Worker lease recoveries: {recoveryCount}
                </Badge>
              ) : null}
            </div>
            <ol className="flex flex-col">
              {correlatedAttempts.map((entry) => (
                <li
                  key={entry.key}
                  data-attempt={entry.attemptNumber}
                  data-outcome={entry.outcome}
                  className="flex flex-col gap-1 border-b border-border/40 px-1 py-2 text-ui-xs last:border-b-0"
                >
                  <div className="flex min-h-7 flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{entry.label}</span>
                    {entry.verdict ? (
                      <SandboxVerdictPill verdict={entry.verdict} />
                    ) : (
                      <Badge
                        variant={
                          entry.outcome === 'passed'
                            ? 'success'
                            : entry.outcome === 'failed' || entry.outcome === 'error'
                              ? 'destructive'
                              : 'muted'
                        }
                        size="xs"
                      >
                        {entry.verdictLabel}
                      </Badge>
                    )}
                    {entry.exitCode !== null ? (
                      <Badge variant="muted" size="xs">
                        exit {entry.exitCode}
                      </Badge>
                    ) : null}
                    {entry.candidateHash ? (
                      <span className="font-mono text-muted-foreground">
                        {entry.candidateHash.slice(0, 12)}
                      </span>
                    ) : null}
                    <span className="ml-auto flex items-center gap-2">
                      {entry.durationMs !== null ? (
                        <HealDuration durationMs={entry.durationMs} />
                      ) : null}
                      <HealEventTime at={entry.createdAt} />
                    </span>
                  </div>
                  {entry.commands.length > 0 || entry.artifactRef ? (
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground">
                      {entry.commands.length > 0 ? (
                        <span className="font-mono">cmd: {entry.commands.join(' && ')}</span>
                      ) : null}
                      {entry.artifactRef ? (
                        <span className="font-mono">artifact: {entry.artifactRef}</span>
                      ) : null}
                    </div>
                  ) : null}
                  {entry.failureReason ? (
                    <p className="text-destructive">{entry.failureReason}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section aria-labelledby={`${headingId}-attempts`} className="flex flex-col gap-1">
          <h2 id={`${headingId}-attempts`} className={HEADING_CLASS}>
            Sandbox executions
          </h2>
          {results.length === 0 ? (
            <p className="text-ui-xs text-muted-foreground">No sandbox executions recorded yet.</p>
          ) : (
            <ul className="flex flex-col">
              {results.map((result) => (
                <li
                  // Attempt numbers repeat when the worker reruns one, so the time is in the key.
                  key={`${String(result.attempt)}-${result.createdAt}`}
                  data-verdict={result.verdict}
                  className="flex flex-col gap-1 border-b border-border/40 px-1 py-2 text-ui-sm last:border-b-0"
                >
                  <div className="flex min-h-7 items-center gap-3">
                    <span className="min-w-0 flex-1 truncate">
                      {result.attempt === 0 ? 'Baseline (attempt 0)' : `Attempt ${result.attempt}`}
                    </span>
                    {result.exitCode !== undefined && result.exitCode !== null ? (
                      <Badge variant="muted" size="xs">
                        exit {result.exitCode}
                      </Badge>
                    ) : null}
                    <SandboxVerdictPill verdict={result.verdict} />
                    <HealDuration durationMs={result.durationMs} />
                    <HealEventTime at={result.createdAt} />
                  </div>
                  {(result.commands?.length ?? 0) > 0 ||
                  result.candidateHash ||
                  result.artifactRef ? (
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-ui-xs text-muted-foreground">
                      {result.commands && result.commands.length > 0 ? (
                        <span className="font-mono">cmd: {result.commands.join(' && ')}</span>
                      ) : null}
                      {result.candidateHash ? (
                        <span className="font-mono">hash: {result.candidateHash.slice(0, 12)}</span>
                      ) : null}
                      {result.artifactRef ? (
                        <span className="font-mono">artifact: {result.artifactRef}</span>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        {patchAttempts && patchAttempts.length > 0 ? (
          <section aria-labelledby={`${headingId}-patches`} className="flex flex-col gap-1">
            <h2 id={`${headingId}-patches`} className={HEADING_CLASS}>
              Patch attempt history
            </h2>
            <ul className="flex flex-col">
              {patchAttempts.map((attempt) => (
                <li
                  key={attempt.id}
                  className="flex flex-col gap-0.5 border-b border-border/40 px-1 py-2 text-ui-xs last:border-b-0"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">
                      Attempt {attempt.attemptNumber}
                    </span>
                    <Badge
                      variant={
                        attempt.outcome === 'passed'
                          ? 'success'
                          : attempt.outcome === 'failed' || attempt.outcome === 'error'
                            ? 'destructive'
                            : 'muted'
                      }
                      size="xs"
                    >
                      {attempt.outcome}
                    </Badge>
                    <span className="font-mono text-muted-foreground">
                      {attempt.candidateHash.slice(0, 12)}
                    </span>
                    <span className="ml-auto">
                      <HealEventTime at={attempt.createdAt} />
                    </span>
                  </div>
                  {attempt.failureReason ? (
                    <p className="text-destructive">{attempt.failureReason}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {hitlDecisions && hitlDecisions.length > 0 ? (
          <section aria-labelledby={`${headingId}-decisions`} className="flex flex-col gap-1">
            <h2 id={`${headingId}-decisions`} className={HEADING_CLASS}>
              Maintainer decision ledger
            </h2>
            <ul className="flex flex-col">
              {hitlDecisions.map((decision) => (
                <li
                  key={decision.id}
                  className="flex flex-col gap-0.5 border-b border-border/40 px-1 py-2 text-ui-xs last:border-b-0"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" size="xs">
                      {decision.action}
                    </Badge>
                    <span className="text-muted-foreground">
                      by {decision.decidedByUserId.slice(0, 8)} · v{decision.runVersion}
                    </span>
                    <span className="ml-auto">
                      <HealEventTime at={decision.decidedAt} />
                    </span>
                  </div>
                  {decision.reason ? <p className="text-foreground">{decision.reason}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
