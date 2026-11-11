import { useId, type ReactNode } from 'react'
import { type SandboxResult } from '@adamant/shared'
import { HealDuration, HealEventTime, SandboxVerdictPill } from '@/components/heals/heal-glyphs'

interface HealSandboxPaneProps {
  /** Oldest first, as the API returns them. */
  readonly results: ReadonlyArray<SandboxResult>
  /** The failing run the sandbox reproduced. Only demo runs carry it today. */
  readonly baselineFailure: string | null
}

const HEADING_CLASS = 'text-ui-xs font-medium tracking-wide text-muted-foreground uppercase'

/** What the sandbox said about each attempt, and the failure it set out to fix. */
export function HealSandboxPane(props: HealSandboxPaneProps): ReactNode {
  const { results, baselineFailure } = props
  const headingId = useId()
  if (results.length === 0 && baselineFailure === null) {
    return (
      <div
        data-testid="heal-sandbox-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-ui-sm font-medium">No sandbox runs yet</p>
        <p className="text-ui-xs text-muted-foreground">
          Each patch is run against the failing checks here before a pull request is opened.
        </p>
      </div>
    )
  }
  return (
    <div data-testid="heal-sandbox" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-4">
        <section aria-labelledby={`${headingId}-attempts`} className="flex flex-col gap-1">
          <h2 id={`${headingId}-attempts`} className={HEADING_CLASS}>
            Attempts
          </h2>
          {results.length === 0 ? (
            <p className="py-1 text-ui-sm text-muted-foreground">No sandbox runs yet</p>
          ) : (
            <ul className="flex flex-col">
              {results.map((result) => (
                <li
                  // Attempt numbers repeat when the worker reruns one, so the time is in the key.
                  key={`${String(result.attempt)}-${result.createdAt}`}
                  data-verdict={result.verdict}
                  className="flex min-h-9 items-center gap-3 border-b border-border/40 px-1 text-ui-sm last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate">Attempt {result.attempt}</span>
                  <SandboxVerdictPill verdict={result.verdict} />
                  <HealDuration durationMs={result.durationMs} />
                  <HealEventTime at={result.createdAt} />
                </li>
              ))}
            </ul>
          )}
        </section>
        {baselineFailure === null ? null : (
          <section aria-labelledby={`${headingId}-failure`} className="flex min-w-0 flex-col gap-2">
            <h2 id={`${headingId}-failure`} className={HEADING_CLASS}>
              Failure the sandbox reproduced
            </h2>
            <pre
              data-testid="heal-sandbox-failure-log"
              className="overflow-x-auto rounded-md border border-border/60 bg-foreground/3 p-3 font-mono text-code-xs leading-5 select-text"
            >
              {baselineFailure}
            </pre>
          </section>
        )}
      </div>
    </div>
  )
}
