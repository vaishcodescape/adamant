import { type ReactNode } from 'react'
import { type RunKind, type RunStatus } from '@adamant/desktop-contract'
import {
  HEAL_STATUS_LABEL,
  HEAL_TONE_CLASS,
  healTone,
  type HealTone,
} from '@/components/heals/heal-status'
import { DEPLOY_OUTCOME_LABEL, type DeployOutcome } from '@/lib/heals/deploy-journey'
import { LivePulse } from '@/components/ui/live-pulse'
import { cn } from '@/lib/utils'

export const HEAL_KIND_LABEL: Readonly<Record<RunKind, string>> = {
  ci: 'CI',
  cd: 'CD',
  security: 'Security',
  conflict: 'Conflict',
}

/** One kind badge: CI, CD, Security or Conflict. */
export function HealKindBadge(props: {
  readonly kind: RunKind | undefined
  readonly className?: string | undefined
}): ReactNode {
  const kind = props.kind ?? 'ci'
  return (
    <span
      data-slot="heal-kind-badge"
      data-kind={kind}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-sm bg-muted/60 px-1.5 text-ui-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap',
        props.className,
      )}
    >
      {HEAL_KIND_LABEL[kind]}
    </span>
  )
}

/** One status badge for every surface: the role colour, and a live pulse while a heal works. */
function deployBadge(outcome: DeployOutcome | null): { label: string; tone: HealTone } | null {
  if (outcome === 'still-failing') return { label: DEPLOY_OUTCOME_LABEL[outcome], tone: 'failure' }
  if (outcome === 'recovered') return { label: DEPLOY_OUTCOME_LABEL[outcome], tone: 'success' }
  if (outcome === 'merge-failed') return { label: DEPLOY_OUTCOME_LABEL[outcome], tone: 'failure' }
  if (outcome === 'merging') return { label: DEPLOY_OUTCOME_LABEL[outcome], tone: 'working' }
  return null
}

export function HealStatusBadge(props: {
  readonly status: RunStatus
  readonly deployOutcome?: DeployOutcome | null
  readonly className: string | undefined
}): ReactNode {
  const override = deployBadge(props.deployOutcome ?? null)
  const tone = override?.tone ?? healTone(props.status)
  return (
    <span
      data-slot="heal-status-badge"
      data-status={props.status}
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-ui-xs font-medium whitespace-nowrap',
        HEAL_TONE_CLASS[tone],
        props.className,
      )}
    >
      {tone === 'working' ? (
        <LivePulse size="xs" tone="active" ariaLabel="In progress" className={undefined} />
      ) : (
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
      )}
      {override?.label ?? HEAL_STATUS_LABEL[props.status]}
    </span>
  )
}
