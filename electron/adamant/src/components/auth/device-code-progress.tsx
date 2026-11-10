// After traycer clients/gui-app/src/components/layout/header/sign-in/device-code-progress.tsx and
// copyable-approval-field.tsx (MIT): the hero card a pending device-flow sign-in shows in place of
// the button. Adamant's API confirms a code the browser page displays, so the code is the card's
// centre rather than a collapsed fallback, and there is no expiry clock to print (the API keeps
// a login open for 15 minutes and answers when it lapses).
import { type ReactNode } from 'react'
import { Check, Copy, SquareArrowOutUpRight } from 'lucide-react'
import { useCopyText } from '@/components/auth/use-copy-text'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { cn } from '@/lib/utils'

export function DeviceCodeProgress(props: {
  readonly userCode: string
  readonly verificationUrl: string
  readonly onCancel: () => void
  readonly cancelling: boolean
}): ReactNode {
  return (
    <div
      className="auth-card-arrive flex w-full flex-col overflow-hidden rounded-lg border border-white/15 bg-white/[0.075] text-white shadow-[0_1.5rem_4rem_rgba(0,0,0,0.34)]"
      data-testid="signin-device-progress"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="space-y-1.5 text-center">
          <h2 className="font-heading font-medium tracking-normal">Confirm in your browser</h2>
          <p className="mx-auto max-w-[36ch] font-sans text-ui-sm leading-5 text-muted-foreground">
            GitHub opened in your browser. After you sign in, check that the page shows this code,
            then confirm.
          </p>
        </div>

        <DeviceCode value={props.userCode} />

        <Button
          asChild
          size="lg"
          className="h-11 w-full border-white/20 bg-white text-zinc-950 hover:bg-white/90"
          data-testid="signin-open-approval"
        >
          {/* A new-window navigation: main's guard refuses it in the app and hands the URL to
              the system browser. */}
          <a href={props.verificationUrl} target="_blank" rel="noreferrer">
            Open browser
            <SquareArrowOutUpRight className="size-4" aria-hidden="true" />
          </a>
        </Button>

        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-white/10 bg-black/[0.18] px-3 py-2 font-sans text-ui-xs text-white/[0.65]"
          aria-live="polite"
        >
          <div className="flex items-center gap-1.5">
            <AgentSpinningDots variant="dots" className="shrink-0" testId="signin-device-spinner" />
            <span className="shrink-0">Waiting for confirmation</span>
          </div>
          <Button
            type="button"
            size="inline-xs"
            variant="link"
            disabled={props.cancelling}
            onClick={props.onCancel}
            data-testid="signin-cancel"
            className="text-white/[0.72] hover:text-white"
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * The code, one glyph to a cell, so it can be compared with the browser's at a glance. The cells
 * are decoration: a screen reader gets the code once, spelled out, from the group's label.
 */
function DeviceCode(props: { readonly value: string }): ReactNode {
  const { copied, failed, copy } = useCopyText()
  const glyphs = [...props.value]
  return (
    <div className="grid gap-1.5">
      {/* "Copied" shares the label's line, so it holds no room under the field. */}
      <div className="flex items-baseline justify-between gap-2 text-overline text-white/60">
        <span className="font-mono uppercase">Code</span>
        <span
          className={cn(
            'font-sans font-normal text-white/[0.62] transition-opacity duration-150',
            copied || failed ? 'opacity-100' : 'opacity-0',
          )}
          aria-live="polite"
        >
          {copied ? 'Copied' : failed ? "Couldn't copy" : ''}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <div
          role="group"
          aria-label={`Code ${glyphs.join(' ')}`}
          data-testid="signin-device-code"
          data-code={props.value}
          className="flex min-w-0 flex-1 items-center justify-center gap-1 select-text"
        >
          {glyphs.map((glyph, index) =>
            glyph === '-' ? (
              <span
                // The code's own layout is its identity: a glyph never moves between cells.
                key={`${index}-dash`}
                aria-hidden="true"
                className="px-0.5 font-mono text-ui-lg text-white/40"
              >
                –
              </span>
            ) : (
              <span
                key={`${index}-${glyph}`}
                aria-hidden="true"
                className="inline-flex h-10 min-w-0 flex-1 items-center justify-center rounded-md border border-white/[0.14] bg-black/[0.16] font-mono text-ui-lg font-semibold tracking-normal text-white"
              >
                {glyph}
              </span>
            ),
          )}
        </div>
        <TooltipWrapper label="Copy code" side="top" sideOffset={undefined} align={undefined}>
          <button
            type="button"
            onClick={() => copy(props.value)}
            aria-label={copied ? 'Copied' : 'Copy code'}
            data-testid="signin-device-code-copy"
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-md border border-white/[0.14] text-white/[0.58] transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-1 focus-visible:ring-white/[0.55] focus-visible:outline-none"
          >
            {copied ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
          </button>
        </TooltipWrapper>
      </div>
    </div>
  )
}
