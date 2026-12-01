import { useId, type ReactNode } from 'react'
import { ExternalLink, GitMerge, GitPullRequest } from 'lucide-react'
import { externalUrl, type PrPublication, type RunStatus } from '@adamant/desktop-contract'
import { HealReviewPacketView } from '@/components/heals/heal-review-packet'
import { HEAL_TONE_CLASS, type HealTone } from '@/components/heals/heal-status'
import { pullRequestStateLabel, shortSha } from '@/components/heals/heal-timeline'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { type ReviewPacket } from '@/lib/heals/review-packet'
import { type HealPaneId } from '@/stores/heals/heal-view-store'
import { cn } from '@/lib/utils'

interface HealPullRequestPaneProps {
  /** The pull request this run opened; null until it has. */
  readonly publication: PrPublication | null
  readonly status: RunStatus
  readonly repository: { readonly owner: string; readonly name: string } | null
  /** The branch the agent pushed, `adamant/{run_id}`. */
  readonly branch: string
  readonly packet?: ReviewPacket | undefined
  readonly onOpenPane?: ((pane: HealPaneId, target?: string | null) => void) | undefined
}

const HEADING_CLASS = 'text-ui-xs font-medium tracking-wide text-muted-foreground uppercase'

/** The pull request's own state, which a run's status only implies. */
function pullRequestTone(status: RunStatus): HealTone {
  switch (status) {
    case 'succeeded':
      return 'success'
    case 'awaiting_hitl':
    case 'changes_requested':
      return 'attention'
    case 'aborted':
      return 'quiet'
    case 'queued':
    case 'running':
    case 'report_only':
    case 'publishing':
    case 'failed':
      return 'working'
  }
}

/**
 * The pull request the run opened: where it stands, the commit it points at and its description
 * as the agent wrote it. The description is plain text here; rendering its markdown comes later.
 */
export function HealPullRequestPane(props: HealPullRequestPaneProps): ReactNode {
  const { publication, repository, status, packet, onOpenPane } = props
  const bodyHeadingId = useId()
  if (publication === null) {
    return (
      <div
        data-testid="heal-pull-request-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-6"
      >
        <div className="text-center">
          <p className="text-ui-sm font-medium">No pull request yet</p>
          <p className="text-ui-xs text-muted-foreground">
            Adamant opens one once a patch has passed the sandbox.
          </p>
        </div>
        {packet ? (
          <div className="w-full max-w-4xl">
            <HealReviewPacketView packet={packet} onOpenPane={onOpenPane} />
          </div>
        ) : null}
      </div>
    )
  }
  // Main checks the URL too; this keeps a non-web scheme out of an href in the first place.
  const href = externalUrl(publication.url)
  const Icon = status === 'succeeded' ? GitMerge : GitPullRequest
  return (
    <div data-testid="heal-pull-request" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-4">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2 className="flex min-w-0 items-center gap-2 text-title-sm">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">Pull request #{publication.number}</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="heal-pull-request-state"
                className={cn(
                  'inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
                  HEAL_TONE_CLASS[pullRequestTone(status)],
                )}
              >
                {pullRequestStateLabel(status)}
              </span>
              {repository === null ? null : (
                <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
                  {repository.owner}/{repository.name}
                </span>
              )}
            </div>
          </div>
          {href === null ? null : (
            <Button asChild variant="outline" size="sm">
              <a href={href} target="_blank" rel="noreferrer" data-testid="heal-pull-request-open">
                Open on GitHub
                <ExternalLink aria-hidden data-icon="inline-end" />
              </a>
            </Button>
          )}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-ui-sm">
          <dt className="text-muted-foreground">Head</dt>
          <dd className="min-w-0">
            {publication.headSha === null ? (
              <span className="text-muted-foreground">Not recorded</span>
            ) : (
              <TooltipWrapper label={publication.headSha} side="top" sideOffset={4} align="start">
                <code className="font-mono text-code-sm select-text">
                  {shortSha(publication.headSha)}
                </code>
              </TooltipWrapper>
            )}
          </dd>
          <dt className="text-muted-foreground">Branch</dt>
          <dd className="min-w-0 truncate">
            <code className="font-mono text-code-sm select-text">{props.branch}</code>
          </dd>
        </dl>
        {packet ? <HealReviewPacketView packet={packet} onOpenPane={onOpenPane} /> : null}
        <section aria-labelledby={bodyHeadingId} className="flex min-w-0 flex-col gap-2">
          <h3 id={bodyHeadingId} className={HEADING_CLASS}>
            Description
          </h3>
          {publication.body === null || publication.body.trim() === '' ? (
            <p className="text-ui-sm text-muted-foreground">
              No description was recorded for this pull request.
            </p>
          ) : (
            <pre
              data-testid="heal-pull-request-body-text"
              className="font-sans text-ui-sm leading-6 wrap-anywhere whitespace-pre-wrap select-text"
            >
              {publication.body}
            </pre>
          )}
        </section>
      </div>
    </div>
  )
}
