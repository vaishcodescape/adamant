// After traycer clients/gui-app/src/components/layout/header/sign-in-button.tsx and its
// sign-in/* parts (MIT), in the hero layout only: the error, the primary button, and the device
// card that takes the button's place while a sign-in waits in the browser. Adamant signs in with
// GitHub through its own API (PR #104's device flow), and offers the sample session beside it.
import { type ReactNode, type SVGProps } from 'react'
import { DeviceCodeProgress } from '@/components/auth/device-code-progress'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import {
  startDemoSession,
  useAuthCancelMutation,
  useAuthStartGithubMutation,
  useSession,
} from '@/hooks/api/use-auth-status'

/** Traycer's hero button, a little wider for the longer label. */
const HERO_PRIMARY_BUTTON_CLASS =
  'h-[clamp(2.5rem,5.2vh,3rem)] w-[min(100%,15rem)] self-center gap-2 text-ui-sm transition-colors duration-200 hover:border-white/60 hover:bg-transparent hover:text-white'

export function SignInControls(): ReactNode {
  const session = useSession()
  const start = useAuthStartGithubMutation()
  const cancel = useAuthCancelMutation()

  if (session.status === 'signed-in' || session.status === 'loading') return null

  if (session.status === 'pending') {
    return (
      <div className="flex w-full flex-col gap-3" data-testid="signin-controls" data-layout="hero">
        <DeviceCodeProgress
          userCode={session.userCode}
          verificationUrl={session.verificationUrl}
          onCancel={() => cancel.mutate()}
          cancelling={cancel.isPending}
        />
      </div>
    )
  }

  return (
    <div className="flex w-full flex-col gap-3" data-testid="signin-controls" data-layout="hero">
      {session.error === null ? null : (
        <div
          className="font-sans text-ui-sm leading-6 text-balance text-destructive"
          data-testid="signin-error"
          role="alert"
        >
          {session.error}
        </div>
      )}
      <Button
        type="button"
        size="lg"
        variant="default"
        disabled={start.isPending}
        onClick={() => start.mutate()}
        data-testid="signin-button"
        className={HERO_PRIMARY_BUTTON_CLASS}
      >
        <GitHubMark className="size-4" />
        Sign in with GitHub
        {start.isPending ? (
          <AgentSpinningDots variant="dots" className="ml-0.5" testId="signin-spinner" />
        ) : null}
      </Button>
      <Button
        type="button"
        size="inline"
        variant="link"
        onClick={startDemoSession}
        data-testid="signin-demo-link"
        className="self-center font-sans text-white/[0.72] hover:text-white"
      >
        Explore with sample data
      </Button>
    </div>
  )
}

/** GitHub's mark, naming the provider on the button that signs in with it. */
function GitHubMark(props: SVGProps<SVGSVGElement>): ReactNode {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <path d="M8 .2a8 8 0 0 0-2.5 15.6c.4.1.5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.4.7.1-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.6 7.6 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.3.5.8.5 1.5v2.2c0 .2.1.5.6.4A8 8 0 0 0 8 .2z" />
    </svg>
  )
}
