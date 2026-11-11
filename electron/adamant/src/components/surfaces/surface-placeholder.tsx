import { type ReactNode } from 'react'
import { AdamantMark } from '@/components/brand/adamant-mark'

/**
 * The frame a not-yet-built surface draws in: centred on the canvas, the mark above a title and
 * one line saying which ticket fills it.
 */
export function SurfacePlaceholder(props: {
  readonly title: string
  readonly note: string
  readonly children: ReactNode
}): ReactNode {
  return (
    <div
      data-testid="surface-placeholder"
      className="flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-5 bg-canvas px-6 text-canvas-foreground"
    >
      <AdamantMark className="size-9 text-primary" />
      <div className="flex max-w-xl flex-col items-center gap-1.5 text-center">
        <h1 className="text-title-md font-medium">{props.title}</h1>
        <p className="text-ui-sm text-muted-foreground">{props.note}</p>
      </div>
      {props.children}
    </div>
  )
}
