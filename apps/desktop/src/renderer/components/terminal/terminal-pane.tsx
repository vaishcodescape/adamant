import { lazy, Suspense, type ReactNode } from 'react'
import { type TerminalInfo } from '@adamant/desktop-contract'
import { TerminalNotice } from '@/components/terminal/terminal-notice'
import { MutedAgentSpinner } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import {
  terminalsAvailable,
  useTerminalCreate,
  useTerminalRestart,
  useTerminals,
} from '@/hooks/api/use-terminals'
import { terminalExitSummary, terminalTitle } from '@/lib/terminal/terminal-title'
import { useTerminalMemoryStore } from '@/stores/terminal/terminal-memory-store'

// xterm is the heaviest thing a terminal brings, and most sessions never open one.
const TerminalSurface = lazy(() =>
  import('@/components/terminal/terminal-surface').then((module) => ({
    default: module.TerminalSurface,
  })),
)

/**
 * One terminal, filling the box it is given. The shell runs in main; this draws it, and says so
 * plainly when there is no shell to draw: outside the desktop app, after the shell has exited,
 * or when the terminal ended with an earlier session.
 */
export function TerminalPane(props: { readonly terminalId: string }): ReactNode {
  if (!terminalsAvailable()) {
    return (
      <TerminalNotice testId="terminal-pane-unavailable" tone="muted" detail={null} action={null}>
        Terminals are available in the desktop app.
      </TerminalNotice>
    )
  }
  return <TerminalPaneBody key={props.terminalId} terminalId={props.terminalId} />
}

function TerminalPaneBody(props: { readonly terminalId: string }): ReactNode {
  const { terminalId } = props
  const terminals = useTerminals()
  const terminal = terminals.data?.find((entry) => entry.id === terminalId) ?? null

  if (terminal !== null) return <LiveTerminal terminal={terminal} />
  if (terminals.isPending) return <OpeningTerminal />
  if (terminals.isError) {
    return (
      <TerminalNotice
        testId={`terminal-pane-error-${terminalId}`}
        tone="destructive"
        detail={null}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={terminals.isRefetching}
            onClick={() => void terminals.refetch()}
          >
            Retry
          </Button>
        }
      >
        {terminals.error.message}
      </TerminalNotice>
    )
  }
  return <EndedTerminal terminalId={terminalId} />
}

function OpeningTerminal(): ReactNode {
  return (
    <div
      role="status"
      className="flex h-full w-full items-center justify-center gap-2 bg-canvas text-ui-sm text-muted-foreground"
    >
      <MutedAgentSpinner />
      <span>Opening terminal…</span>
    </div>
  )
}

function LiveTerminal(props: { readonly terminal: TerminalInfo }): ReactNode {
  const { terminal } = props
  const exited = terminal.status === 'exited'
  return (
    <div
      data-testid={`terminal-pane-${terminal.id}`}
      data-terminal-status={terminal.status}
      className="flex h-full min-h-0 w-full flex-col bg-canvas"
    >
      {/* `relative` anchors the absolutely positioned terminal, and `min-h-0 flex-1` gives it
          a definite box from the column, with or without the exit bar below it. */}
      <div className="relative min-h-0 flex-1">
        <Suspense fallback={<OpeningTerminal />}>
          <TerminalSurface terminalId={terminal.id} exited={exited} />
        </Suspense>
      </div>
      {exited ? <ExitedBar terminal={terminal} /> : null}
    </div>
  )
}

/** Shown under an exited terminal, whose last output stays readable above it. */
function ExitedBar(props: { readonly terminal: TerminalInfo }): ReactNode {
  const { terminal } = props
  const restart = useTerminalRestart()
  return (
    <div
      role="status"
      data-testid={`terminal-pane-exited-${terminal.id}`}
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/60 px-3 py-1.5 text-ui-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        {terminalExitSummary(terminal)}
        {restart.isError ? (
          <span className="text-destructive"> {restart.error.message}</span>
        ) : null}
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={restart.isPending}
        onClick={() => restart.mutate(terminal.id)}
      >
        Restart
        {restart.isPending ? <MutedAgentSpinner /> : null}
      </Button>
    </div>
  )
}

/**
 * The pane was handed a terminal main does not have: its shell ended with an earlier session,
 * or it was closed elsewhere. A remembered one can be started again under the same id, so the
 * tab that still points at it shows the new shell.
 */
function EndedTerminal(props: { readonly terminalId: string }): ReactNode {
  const { terminalId } = props
  const remembered = useTerminalMemoryStore((state) => state.remembered[terminalId] ?? null)
  const create = useTerminalCreate()

  if (remembered === null) {
    return (
      <TerminalNotice
        testId={`terminal-pane-ended-${terminalId}`}
        tone="muted"
        detail={null}
        action={null}
      >
        This terminal is no longer open.
      </TerminalNotice>
    )
  }

  const name = terminalTitle({
    title: remembered.title,
    cwd: remembered.cwd,
    process: null,
    shell: remembered.shell,
  })
  return (
    <TerminalNotice
      testId={`terminal-pane-ended-${terminalId}`}
      tone="muted"
      detail={
        create.isError ? (
          <span className="text-destructive">{create.error.message}</span>
        ) : (
          <StartTruncatedText className="block max-w-full truncate">
            {remembered.cwd}
          </StartTruncatedText>
        )
      }
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={create.isPending}
          onClick={() =>
            create.mutate({
              cwd: remembered.cwd,
              revive: { id: terminalId, title: remembered.title },
            })
          }
        >
          Start again
          {create.isPending ? <MutedAgentSpinner /> : null}
        </Button>
      }
    >
      {name} is no longer running.
    </TerminalNotice>
  )
}
