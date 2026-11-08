import { CopyButton } from '../common/CopyButton'
import { TerminalIcon } from '../ui/icons'

/** pytest/jest failure markers worth drawing the eye to. */
function lineTone(line: string): string {
  if (/^(E\s|>\s|FAILED|FAIL\b|Error|AssertionError|✕)/.test(line.trimStart())) return 'is-bad'
  if (/^(PASSED|PASS\b|✓|ok\b)/.test(line.trimStart()) || /\bpassed\b/.test(line)) {
    return /\bfailed\b/.test(line) ? 'is-bad' : 'is-ok'
  }
  if (line.startsWith('$ ')) return 'is-cmd'
  if (/^[=_-]{5,}/.test(line.trim())) return 'is-rule'
  return ''
}

export function FailureLog({
  log,
  emptyMessage,
}: {
  log: string | undefined
  emptyMessage: string
}) {
  if (!log) {
    return (
      <div className="empty-state is-tall">
        <TerminalIcon size={24} />
        <p>No failure log</p>
        <span>{emptyMessage}</span>
      </div>
    )
  }

  const lines = log.split('\n')
  return (
    <div className="log">
      <div className="log-head">
        <span>Baseline test run</span>
        <span className="text-muted">{lines.length} lines</span>
        <CopyButton value={log} label="log" text="Copy" className="ml-auto" />
      </div>
      <pre className="log-body">
        {lines.map((line, i) => (
          <span key={i} className={`log-line ${lineTone(line)}`}>
            <span className="log-num" aria-hidden="true">
              {i + 1}
            </span>
            <span>{line || ' '}</span>
          </span>
        ))}
      </pre>
    </div>
  )
}
