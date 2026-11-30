import { type ReactNode } from 'react'
import { ExternalLink, Rocket, Workflow } from 'lucide-react'
import { externalUrl } from '@adamant/desktop-contract'
import { HealStageGlyph } from '@/components/heals/heal-glyphs'
import { HEAL_TONE_CLASS, type HealTone } from '@/components/heals/heal-status'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import {
  DEPLOY_OUTCOME_LABEL,
  type DeployJourney,
  type DeployOutcome,
  type DeployStep,
} from '@/lib/heals/deploy-journey'
import { useCompactRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'

const OUTCOME_TONE: Readonly<Record<DeployOutcome, HealTone>> = {
  fixing: 'working',
  'needs-review': 'attention',
  'awaiting-deploy': 'working',
  recovered: 'success',
  'still-failing': 'failure',
  stopped: 'quiet',
  merging: 'working',
  'merge-failed': 'failure',
}

/** The deploy's outcome in its role colour, shaped like the heal status badge. */
export function DeployOutcomeBadge(props: { readonly outcome: DeployOutcome }): ReactNode {
  return (
    <span
      data-outcome={props.outcome}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
        HEAL_TONE_CLASS[OUTCOME_TONE[props.outcome]],
      )}
    >
      {DEPLOY_OUTCOME_LABEL[props.outcome]}
    </span>
  )
}

/** The environment a CD heal is repairing, as a chip: "production", "staging". */
export function DeployEnvironmentChip(props: { readonly environment: string }): ReactNode {
  return (
    <span
      data-testid="heal-deploy-environment"
      className="inline-flex h-5 min-w-0 shrink items-center gap-1 rounded-sm bg-foreground/8 px-1.5 text-ui-xs font-medium text-foreground/80"
    >
      <Rocket aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{props.environment}</span>
    </span>
  )
}

/**
 * The CD heal's Deploy panel: where the deploy goes, which workflow broke, and the journey from
 * the failed deploy to the next one - the fix, the person's review (CD fixes are never merged
 * on their own), and the deploy run that says whether the fix worked. Every step comes from the
 * run's audit trail; a link appears only when GitHub gave one.
 */
export function HealDeployPanel(props: {
  readonly journey: DeployJourney
  /** `owner/name`, for the workflow file's link; null when the directory does not know it. */
  readonly repository: string | null
  /** The commit that failed, so the link opens the workflow that actually ran. */
  readonly sha: string
}): ReactNode {
  const { journey } = props
  const ref = props.sha
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const workflowHref =
    journey.workflow === null || props.repository === null
      ? null
      : externalUrl(
          `https://github.com/${props.repository}/blob/${ref}/${journey.workflow.path
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`,
        )
  return (
    <div data-testid="heal-deploy-panel" className="flex flex-col gap-3 px-1 pb-2">
      <div className="flex flex-col gap-2 rounded-lg bg-foreground/3 p-2.5 ring-1 ring-border ring-inset">
        <div className="flex min-w-0 items-center gap-2">
          {journey.environment === null ? (
            <span className="text-ui-xs text-muted-foreground">No environment named</span>
          ) : (
            <DeployEnvironmentChip environment={journey.environment} />
          )}
          <span className="ml-auto">
            <DeployOutcomeBadge outcome={journey.outcome} />
          </span>
        </div>
        {journey.workflow === null ? null : (
          <div className="flex min-w-0 items-start gap-2 text-ui-sm">
            <Workflow aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{journey.workflow.name ?? 'Deploy workflow'}</span>
              <StartTruncatedText className="block min-w-0 font-mono text-code-xs text-muted-foreground">
                {journey.workflow.path}
              </StartTruncatedText>
            </div>
            {workflowHref === null ? null : (
              <a
                href={workflowHref}
                target="_blank"
                rel="noreferrer"
                aria-label="Open the workflow file on GitHub"
                className="rounded-sm p-0.5 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            )}
          </div>
        )}
      </div>

      <ol aria-label="Deploy journey" className="flex flex-col">
        {journey.steps.map((step, index) => (
          <DeployStepRow key={step.key} step={step} last={index === journey.steps.length - 1} />
        ))}
      </ol>

      {journey.outcome === 'needs-review' ? (
        <p
          data-testid="heal-deploy-review-note"
          className="rounded-md bg-warning/10 px-2.5 py-2 text-ui-xs text-pretty text-warning-foreground"
        >
          A deploy fix is never merged automatically. Review and merge the pull request, and the
          next run of the deploy workflow will show here whether it worked.
        </p>
      ) : null}
    </div>
  )
}

/**
 * One step of the journey: its glyph on a line joining it to the next step, the title, a line
 * of detail, when it happened, and the GitHub page that shows it.
 */
function DeployStepRow(props: { readonly step: DeployStep; readonly last: boolean }): ReactNode {
  const { step } = props
  const href = step.url === null ? null : externalUrl(step.url)
  return (
    <li
      data-testid={`heal-deploy-step-${step.key}`}
      data-state={step.state}
      className="flex gap-2.5"
    >
      <span className="relative flex w-3.5 shrink-0 justify-center">
        <span className="relative z-10 mt-1 bg-sidebar">
          <HealStageGlyph state={step.state} />
        </span>
        {props.last ? null : (
          <span
            aria-hidden
            className={cn(
              'absolute top-5 bottom-0 w-px',
              step.state === 'done' || step.state === 'failed' ? 'bg-border' : 'bg-border/50',
            )}
          />
        )}
      </span>
      <div className={cn('flex min-w-0 flex-1 flex-col pb-3', props.last && 'pb-0')}>
        <div className="flex min-h-6 min-w-0 items-center gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-ui-sm',
              step.state === 'waiting' ? 'text-muted-foreground' : 'text-foreground',
            )}
          >
            {step.title}
          </span>
          {step.at === null ? null : <StepTime at={step.at} />}
          {href === null ? null : (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${step.title.toLowerCase()} on GitHub`}
              className="rounded-sm p-0.5 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
        </div>
        {step.detail === null ? null : (
          <p
            className={cn(
              'text-ui-xs text-pretty',
              step.state === 'failed' && step.key !== 'broke'
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {step.detail}
          </p>
        )}
      </div>
    </li>
  )
}

/** A leaf, so the shared clock repaints this label and not the panel. */
function StepTime(props: { readonly at: string }): ReactNode {
  const age = useCompactRelativeTime(Date.parse(props.at))
  return <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">{age}</span>
}
