import { type ReactNode } from 'react'
import { GitPullRequest } from 'lucide-react'
import { externalUrl, type RunKind, type RunStatus } from '@adamant/desktop-contract'
import { DeployEnvironmentChip } from '@/components/heals/heal-deploy-panel'
import { HealKindBadge, HealStatusBadge } from '@/components/heals/heal-status-badge'
import { type DeployOutcome } from '@/lib/heals/deploy-journey'
import { WINDOW_CORNER_RESERVE_CLASS } from '@/components/layout/header/window-corner-actions'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { formatFullTimestamp, useRelativeTimestamp } from '@/lib/relative-time'
import { cn } from '@/lib/utils'

interface HealHeaderProps {
  readonly title: string
  /** Null until the run or the heal directory has answered. */
  readonly status: RunStatus | null
  readonly kind?: RunKind | null
  /** A CD heal's deploy environment ("production"), shown beside its kind. */
  readonly environment?: string | null
  /** The run is still being read, so a missing status is a placeholder and not a gap. */
  readonly loading: boolean
  readonly repository: { readonly owner: string; readonly name: string } | null
  readonly startedAt: string | null
  readonly pullRequest: { readonly number: number; readonly url: string } | null
  /** Set for a CD heal, so a follow-up deploy can replace the Merged badge. */
  readonly deployOutcome?: DeployOutcome | null
}

/** Which heal this is and where it stands: one row above the rail and the canvas. */
export function HealHeader(props: HealHeaderProps): ReactNode {
  const { pullRequest, repository } = props
  // Main checks the URL too; this keeps a non-web scheme out of an href in the first place.
  const href = pullRequest === null ? null : externalUrl(pullRequest.url)
  return (
    <header
      data-testid="heal-header"
      className={cn('flex h-11 shrink-0 items-center gap-3 pl-4', WINDOW_CORNER_RESERVE_CLASS)}
    >
      <h1 className="min-w-0 truncate text-ui-sm font-medium">{props.title}</h1>
      {props.kind ? <HealKindBadge kind={props.kind} className={undefined} /> : null}
      {props.environment ? <DeployEnvironmentChip environment={props.environment} /> : null}
      {props.status !== null ? (
        <HealStatusBadge
          status={props.status}
          deployOutcome={props.deployOutcome ?? null}
          className={undefined}
        />
      ) : props.loading ? (
        <Skeleton className="h-5 w-20 shrink-0" />
      ) : null}
      {repository === null ? null : (
        <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
          {repository.owner}/{repository.name}
        </span>
      )}
      {props.startedAt === null ? null : <HealStarted at={props.startedAt} />}
      {pullRequest === null || href === null ? null : (
        <Button asChild variant="outline" size="xs" className="ml-auto">
          <a href={href} target="_blank" rel="noreferrer" data-testid="heal-header-open-pr">
            <GitPullRequest aria-hidden />
            Open pull request
            <span className="text-muted-foreground tabular-nums">#{pullRequest.number}</span>
          </a>
        </Button>
      )}
    </header>
  )
}

/** A leaf, so the shared minute tick repaints this label and not the header. */
function HealStarted(props: { readonly at: string }): ReactNode {
  const timestamp = Date.parse(props.at)
  const age = useRelativeTimestamp(timestamp)
  if (Number.isNaN(timestamp)) return null
  // "Just now" and "Yesterday" are sentence starts; here they follow a word.
  const words = age === 'Just now' || age === 'Yesterday' ? age.toLowerCase() : age
  return (
    <TooltipWrapper
      label={formatFullTimestamp(timestamp)}
      side="bottom"
      sideOffset={4}
      align="start"
    >
      <time
        dateTime={props.at}
        className="shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground"
      >
        Started {words}
      </time>
    </TooltipWrapper>
  )
}
