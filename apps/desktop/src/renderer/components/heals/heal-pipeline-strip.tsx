// The pipeline on the canvas, under the header, so it stays visible when the sidebar is collapsed.
import { type ReactNode } from 'react'
import { HealStageGlyph } from '@/components/heals/heal-glyphs'
import { type HealStageSummary } from '@/components/heals/heal-timeline'
import { type DeployStep } from '@/lib/heals/deploy-journey'
import { cn } from '@/lib/utils'

interface StripItem {
  readonly key: string
  readonly title: string
  readonly state: HealStageSummary['state']
}

function PipelineItem(props: { readonly item: StripItem; readonly last: boolean }): ReactNode {
  const waiting = props.item.state === 'waiting' || props.item.state === 'skipped'
  return (
    <li className="flex min-w-0 items-center gap-2">
      <span className="flex min-w-0 items-center gap-1.5">
        <HealStageGlyph state={props.item.state} />
        <span
          className={cn(
            'truncate text-ui-xs',
            waiting ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {props.item.title}
        </span>
      </span>
      {props.last ? null : (
        <span aria-hidden className="text-muted-foreground/40 text-ui-xs">
          →
        </span>
      )}
    </li>
  )
}

/** The six heal stages, or the deploy journey when this run is a deploy. */
export function HealPipelineStrip(props: {
  readonly stages: readonly HealStageSummary[]
  readonly journey: readonly DeployStep[] | null
}): ReactNode {
  const items: StripItem[] =
    props.journey === null
      ? props.stages.map((stage) => ({
          key: stage.groupKey ?? stage.title,
          title: stage.title,
          state: stage.state,
        }))
      : props.journey.map((step) => ({ key: step.key, title: step.title, state: step.state }))
  if (items.length === 0) return null
  return (
    <ol
      data-testid="heal-pipeline"
      className="flex shrink-0 items-center gap-3 overflow-x-auto border-b border-border px-4 py-2"
    >
      {items.map((item, index) => (
        <PipelineItem key={item.key} item={item} last={index === items.length - 1} />
      ))}
    </ol>
  )
}
