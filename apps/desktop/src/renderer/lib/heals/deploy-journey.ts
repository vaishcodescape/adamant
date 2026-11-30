// No React and no DOM, so node:test loads it as it is. The contract import is types only.
import { type ApiRunDetail, type AuditEvent, type RunKind } from '@adamant/desktop-contract'

/**
 * The kind the heal surface shows. A deploy classification from either the open
 * detail or the directory wins over a stale `ci`. Security and conflict stay as stored.
 */
export function visibleHealKind(
  detail: RunKind | null | undefined,
  listed: RunKind | null | undefined,
): RunKind | null {
  if (detail === 'security' || listed === 'security') return 'security'
  if (detail === 'conflict' || listed === 'conflict') return 'conflict'
  if (detail === 'cd' || listed === 'cd') return 'cd'
  return detail ?? listed ?? null
}

/** The glyph states the heal timeline already draws, reused so a CD step reads like a stage. */
export type DeployStepState = 'done' | 'running' | 'review' | 'failed' | 'waiting'

export interface DeployStep {
  readonly key: 'broke' | 'fix' | 'review' | 'deploy'
  readonly title: string
  readonly state: DeployStepState
  /** One short line under the title, or null. */
  readonly detail: string | null
  /** When the step finished or failed, from the audit trail. */
  readonly at: string | null
  /** A GitHub page that shows this step: the pull request, or the deploy run. Https only. */
  readonly url: string | null
}

export type DeployOutcome =
  | 'fixing'
  | 'needs-review'
  | 'merging'
  | 'merge-failed'
  | 'awaiting-deploy'
  | 'recovered'
  | 'still-failing'
  | 'stopped'

export interface DeployJourney {
  /** The GitHub environment the failing workflow deploys to, when it names one. */
  readonly environment: string | null
  readonly workflow: { readonly name: string | null; readonly path: string } | null
  readonly outcome: DeployOutcome
  readonly steps: ReadonlyArray<DeployStep>
}

export const DEPLOY_OUTCOME_LABEL: Readonly<Record<DeployOutcome, string>> = {
  fixing: 'Preparing a fix',
  'needs-review': 'Needs your review',
  merging: 'Merging',
  'merge-failed': 'Merge failed',
  'awaiting-deploy': 'Waiting for the next deploy',
  recovered: 'Deploy recovered',
  'still-failing': 'Deploy still failing',
  stopped: 'Stopped before a fix',
}

function last(events: ReadonlyArray<AuditEvent>, types: ReadonlyArray<string>): AuditEvent | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event !== undefined && types.includes(event.eventType)) return event
  }
  return null
}

function text(event: AuditEvent | null, key: string): string | null {
  const value = event?.payload[key]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function numberOf(event: AuditEvent | null, key: string): number | null {
  const value = event?.payload[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** A link only when it is a GitHub https page; anything else is left out rather than drawn. */
function githubUrl(value: string | null): string | null {
  if (value === null) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com' ? url.href : null
  } catch {
    return null
  }
}

const ACTIVE = new Set(['queued', 'running', 'publishing'])
const STOPPED = new Set(['failed', 'aborted', 'report_only'])
// A CD fix is never merged by the heal itself, so `run.merged` alone would miss it: a person
// merges it in the app (`run.succeeded`) or on GitHub (`pull_request.merged`). The server reads
// the same three when it waits for the next deploy.
const MERGE_EVENTS = ['run.merged', 'run.succeeded', 'pull_request.merged']

/**
 * A CD heal read as the deploy it is repairing: the deploy that broke, the fix, the person's
 * review (CD fixes are never merged on their own), and the next run of the deploy workflow,
 * which says whether the fix worked. Built only from the run and its audit trail - a step with
 * no event behind it is waiting, never assumed done. Null for any heal that is not CD.
 */
export function deployJourneyOf(
  detail: Pick<ApiRunDetail, 'run' | 'auditEvents' | 'prPublication'>,
): DeployJourney | null {
  const { run, auditEvents: events } = detail
  if (run.kind !== 'cd') return null

  const retrieved = last(events, ['run.retrieved']) ?? last(events, ['run.unfixable_failure'])
  const environment = text(retrieved, 'environment')
  const workflowPath = text(retrieved, 'workflowPath')
  const workflowName = text(retrieved, 'workflowName')
  const workflow = workflowPath === null ? null : { name: workflowName, path: workflowPath }

  const opened = last(events, ['run.pr_opened'])
  const review = last(events, ['run.awaiting_review'])
  const merged = last(events, MERGE_EVENTS)
  const mergeFailed = last(events, ['run.merge_failed'])
  const deployed = last(events, ['run.deploy_recovered', 'run.deploy_failed'])
  const gaveUp = last(events, ['run.gave_up'])
  const stoppedEvent = last(events, [
    'run.gave_up',
    'run.unfixable_failure',
    'run.failed',
    'run.aborted',
  ])

  const pr =
    detail.prPublication ??
    (run.prUrl && run.prNumber ? { number: run.prNumber, url: run.prUrl } : null)
  const prUrl = githubUrl(pr?.url ?? text(opened, 'prUrl') ?? text(review, 'prUrl'))
  const prNumber = pr?.number ?? numberOf(opened, 'prNumber') ?? numberOf(review, 'prNumber')
  const hasPr = prUrl !== null || opened !== null || review !== null
  const stopped = STOPPED.has(run.status) && !hasPr && merged === null

  const deployName = workflowName ?? (workflowPath === null ? 'the deploy workflow' : workflowPath)
  const steps: DeployStep[] = [
    {
      key: 'broke',
      title: 'Deploy failed',
      state: 'failed',
      detail: `${deployName} failed at ${run.sourceSha.slice(0, 7)}`,
      at: run.createdAt,
      url: null,
    },
    {
      key: 'fix',
      title: 'Fix prepared',
      state: hasPr ? 'done' : stopped ? 'failed' : ACTIVE.has(run.status) ? 'running' : 'waiting',
      detail: hasPr
        ? prNumber === null
          ? 'Pull request opened'
          : `Pull request #${String(prNumber)} opened`
        : stopped
          ? (text(gaveUp, 'lastFailure') ??
            text(stoppedEvent, 'error') ??
            text(stoppedEvent, 'reason') ??
            'The heal stopped without a fix')
          : 'Writing and testing a fix',
      at: opened?.createdAt ?? null,
      url: prUrl,
    },
    {
      key: 'review',
      title: 'Your review',
      state:
        merged !== null
          ? 'done'
          : mergeFailed !== null
            ? 'failed'
            : run.status === 'publishing'
              ? 'running'
              : hasPr && (run.status === 'awaiting_hitl' || run.status === 'changes_requested')
                ? 'review'
                : 'waiting',
      detail:
        merged !== null
          ? 'Merged'
          : mergeFailed !== null
            ? (text(mergeFailed, 'error') ?? 'The merge did not go through')
            : run.status === 'publishing'
              ? 'Merging the pull request'
              : run.status === 'changes_requested'
                ? 'Changes requested on the pull request'
                : 'Deploy fixes are never merged automatically',
      at: merged?.createdAt ?? mergeFailed?.createdAt ?? null,
      url: prUrl,
    },
    {
      key: 'deploy',
      title: 'Next deploy',
      state:
        deployed?.eventType === 'run.deploy_recovered'
          ? 'done'
          : deployed?.eventType === 'run.deploy_failed'
            ? 'failed'
            : merged !== null
              ? 'running'
              : 'waiting',
      detail:
        deployed?.eventType === 'run.deploy_recovered'
          ? `${text(deployed, 'workflowName') ?? deployName} passed`
          : deployed?.eventType === 'run.deploy_failed'
            ? (text(deployed, 'error') ?? `${deployName} failed again`)
            : merged !== null
              ? `Waiting for the next run of ${deployName}`
              : `Runs after the fix is merged`,
      at: deployed?.createdAt ?? null,
      url: githubUrl(text(deployed, 'htmlUrl')),
    },
  ]

  const outcome: DeployOutcome =
    deployed?.eventType === 'run.deploy_recovered'
      ? 'recovered'
      : deployed?.eventType === 'run.deploy_failed'
        ? 'still-failing'
        : merged !== null
          ? 'awaiting-deploy'
          : stopped
            ? 'stopped'
            : run.status === 'publishing'
              ? 'merging'
              : mergeFailed !== null
                ? 'merge-failed'
                : hasPr
                  ? 'needs-review'
                  : 'fixing'

  return { environment, workflow, outcome, steps }
}
