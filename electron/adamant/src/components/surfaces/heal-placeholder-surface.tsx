import { type ReactNode } from 'react'
import { useRunQuery } from '@/hooks/api/use-runs'
import { useHealEntry, useRepositoryEntry } from '@/stores/heals/heal-directory-store'
import { HealStatusBadge } from '@/components/heals/heal-status-badge'
import { HEAL_STAGE_VERBS, healTone } from '@/components/heals/heal-status'
import { SurfacePlaceholder } from '@/components/surfaces/surface-placeholder'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { WorkingShimmerText } from '@/components/ui/working-shimmer-text'

/**
 * A heal tab until the heal view lands (P2b): which run this is, where it stands, and the
 * working line while the pipeline is moving.
 */
export function HealPlaceholderSurface(props: { readonly runId: string }): ReactNode {
  const entry = useHealEntry(props.runId)
  const repository = useRepositoryEntry(entry?.repositoryId ?? null)
  const detail = useRunQuery(props.runId)
  const status = detail.data?.run.status ?? entry?.status ?? null
  const events = detail.data?.auditEvents.length ?? 0
  // Which verb the working line shows: the pipeline writes about two audit events a stage.
  const verb = HEAL_STAGE_VERBS[Math.min(HEAL_STAGE_VERBS.length - 1, Math.floor(events / 2))]
  return (
    <SurfacePlaceholder
      title={entry?.title ?? 'Heal'}
      note="The heal view lands in P2b: the pipeline as a transcript, the patch, the sandbox verdicts and the pull request."
    >
      <div className="flex flex-col items-center gap-3">
        <div className="flex items-center gap-2">
          {status === null ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : (
            <HealStatusBadge status={status} className={undefined} />
          )}
          {repository === null ? null : (
            <span className="text-ui-xs text-muted-foreground">
              {repository.owner}/{repository.name}
            </span>
          )}
        </div>
        {status !== null && healTone(status) === 'working' && verb !== undefined ? (
          <span className="flex items-center gap-2 text-ui-sm text-muted-foreground">
            <WorkingShimmerText className={undefined}>{`${verb}…`}</WorkingShimmerText>
          </span>
        ) : null}
        <code className="rounded-sm bg-foreground/5 px-1.5 py-0.5 text-code-xs text-muted-foreground select-text">
          {props.runId}
        </code>
        {detail.isError ? (
          <p className="text-ui-xs text-destructive">{detail.error.message}</p>
        ) : null}
      </div>
    </SurfacePlaceholder>
  )
}
