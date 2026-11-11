import { useId, useState, type ReactNode } from 'react'
import { ArrowUp } from 'lucide-react'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'

interface ComposerSendButtonProps {
  /**
   * Why the prompt cannot send right now, or `null` when it can. The button then stays
   * focusable (`aria-disabled`, never `disabled`) and this is its tooltip, so the reason is
   * reachable by hover and by keyboard focus alike.
   */
  readonly blockedReason: string | null
  /** A send is in flight: the glyph becomes the spinner. */
  readonly pending: boolean
  /** True for a moment after a blocked send was tried, to show the reason without a hover. */
  readonly reasonRevealed: boolean
  readonly onReasonDismiss: () => void
  /** Called for every press. The composer decides whether it sends or reveals the reason. */
  readonly onSubmit: () => void
}

const BUTTON_CLASS_NAME =
  'size-8 rounded-full disabled:bg-foreground/8 disabled:text-muted-foreground aria-disabled:cursor-not-allowed aria-disabled:bg-foreground/8 aria-disabled:text-muted-foreground aria-disabled:hover:bg-foreground/8'

export function ComposerSendButton(props: ComposerSendButtonProps): ReactNode {
  const { blockedReason, pending, reasonRevealed, onReasonDismiss, onSubmit } = props
  const reasonId = useId()
  const [hovered, setHovered] = useState(false)
  const blocked = blockedReason !== null

  return (
    <>
      <TooltipWrapper
        label={blocked ? blockedReason : 'Send'}
        side="top"
        sideOffset={undefined}
        align={undefined}
        open={hovered || (blocked && reasonRevealed)}
        onOpenChange={(open) => {
          setHovered(open)
          if (!open) onReasonDismiss()
        }}
      >
        <Button
          type="button"
          size="icon"
          aria-disabled={blocked || undefined}
          aria-label="Send"
          aria-describedby={blocked ? reasonId : undefined}
          aria-keyshortcuts="Enter Meta+Enter Control+Enter"
          data-testid="composer-send"
          className={BUTTON_CLASS_NAME}
          onClick={onSubmit}
        >
          {pending ? (
            <AgentSpinningDots
              className={undefined}
              testId="composer-send-pending"
              variant={undefined}
            />
          ) : (
            <ArrowUp className="size-4" />
          )}
        </Button>
      </TooltipWrapper>
      {/* The tooltip is hover and focus chrome; this is the same sentence for a screen reader,
          which reads it as the button's description without waiting for the tooltip to open. */}
      {blocked ? (
        <span id={reasonId} className="sr-only">
          {blockedReason}
        </span>
      ) : null}
    </>
  )
}
