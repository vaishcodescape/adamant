import { type ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface TerminalNoticeProps {
  readonly children: ReactNode
  /** A second, quieter line: the folder, or what to do next. */
  readonly detail: ReactNode
  readonly action: ReactNode
  readonly tone: 'muted' | 'destructive'
  readonly testId: string
}

/** What a terminal pane shows in place of a terminal: one line, centred, with at most one way on. */
export function TerminalNotice(props: TerminalNoticeProps): ReactNode {
  return (
    <div
      data-testid={props.testId}
      className={cn(
        'flex h-full w-full flex-col items-center justify-center gap-2 bg-canvas p-4 text-center text-ui-sm',
        props.tone === 'destructive' ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      <span className="max-w-full min-w-0 break-words">{props.children}</span>
      {props.detail === null ? null : (
        <span className="max-w-full min-w-0 text-ui-xs break-words text-muted-foreground">
          {props.detail}
        </span>
      )}
      {props.action}
    </div>
  )
}
