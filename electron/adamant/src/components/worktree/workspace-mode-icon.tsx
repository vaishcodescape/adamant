import { type ReactNode } from 'react'
import { Laptop, Split } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The checkout itself, or a worktree (new and existing share the rotated split). */
export function WorkspaceModeIcon(props: {
  readonly mode: 'local' | 'worktree'
  readonly className: string | undefined
}): ReactNode {
  return props.mode === 'worktree' ? (
    <Split className={cn('size-3.5 shrink-0 rotate-90', props.className)} aria-hidden />
  ) : (
    <Laptop className={cn('size-3.5 shrink-0', props.className)} aria-hidden />
  )
}
