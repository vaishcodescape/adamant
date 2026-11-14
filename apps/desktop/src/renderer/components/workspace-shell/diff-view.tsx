import { type CSSProperties, type ReactNode } from 'react'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import {
  type DiffFile,
  type DiffFileStatus,
  type DiffHunk,
  type DiffLine,
} from '@/lib/diff/parse-unified-diff'
import { cssEscape } from '@/lib/dom/css-escape'
import { cn } from '@/lib/utils'

const STATUS_LABEL: Readonly<Record<DiffFileStatus, string>> = {
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  modified: 'Modified',
}

const STATUS_CLASS: Readonly<Record<DiffFileStatus, string>> = {
  added: 'text-success',
  deleted: 'text-destructive',
  renamed: 'text-info',
  modified: 'text-muted-foreground',
}

const MARKER: Readonly<Record<DiffLine['kind'], string>> = {
  add: '+',
  del: '-',
  context: ' ',
  meta: ' ',
}

const STAT_CLASS = 'shrink-0 text-ui-xs font-medium tabular-nums'

/** A line of plain words inside a diff: "Binary file, not shown." */
export const DIFF_NOTE_CLASS = 'px-3 py-3 text-ui-sm text-muted-foreground'

/**
 * Scrolls a diff pane to one file's section. Measured against the scroller rather than
 * `scrollIntoView`, which would also scroll every clipped ancestor up to the window. Returns
 * whether the file was there.
 */
export function scrollToDiffFile(scroller: HTMLElement | null, path: string): boolean {
  const target =
    scroller?.querySelector<HTMLElement>(`[data-file-path="${cssEscape(path)}"]`) ?? null
  if (scroller === null || target === null) return false
  scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  return true
}

export function DiffFileHeader(props: {
  readonly path: string
  readonly previousPath: string | null
  /** Null when the diff was cut before this file, so nothing says what happened to it. */
  readonly status: DiffFileStatus | null
  readonly additions: number
  readonly deletions: number
}): ReactNode {
  return (
    <header className="sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-border/60 bg-canvas px-3">
      {props.status === null ? null : (
        <span className={cn('shrink-0 text-ui-xs font-medium', STATUS_CLASS[props.status])}>
          {STATUS_LABEL[props.status]}
        </span>
      )}
      <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs select-text">
        {props.path === '' ? 'Unnamed file' : props.path}
      </StartTruncatedText>
      {props.previousPath === null ? null : (
        <span className="hidden min-w-0 truncate text-ui-xs text-muted-foreground @md:block">
          from {props.previousPath}
        </span>
      )}
      <span className={cn(STAT_CLASS, 'text-success')}>+{props.additions}</span>
      <span className={cn(STAT_CLASS, 'text-destructive')}>−{props.deletions}</span>
    </header>
  )
}

/**
 * One file of a unified diff: its header, then its hunks. The section scrolls sideways on its
 * own, so a long line in one file never widens the others.
 */
export function DiffFileSection(props: {
  readonly file: DiffFile
  readonly additions: number
  readonly deletions: number
  /** A control for one hunk, drawn at the end of its header line: stage or unstage it. */
  readonly hunkAction?: ((hunk: DiffHunk, index: number) => ReactNode) | undefined
}): ReactNode {
  const { file } = props
  // Wide enough for the longest line number in the file, so every hunk's gutter lines up.
  let highest = 1
  for (const hunk of file.hunks) {
    highest = Math.max(highest, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines)
    for (const line of hunk.lines) {
      highest = Math.max(highest, line.oldNumber ?? 0, line.newNumber ?? 0)
    }
  }
  const gutter: CSSProperties = { width: `${String(String(highest).length + 2)}ch` }
  return (
    <section
      data-file-path={file.path}
      data-status={file.status}
      aria-label={file.path === '' ? 'Unnamed file' : file.path}
      className="@container border-b border-border/60"
    >
      <DiffFileHeader
        path={file.path}
        previousPath={file.previousPath}
        status={file.status}
        additions={props.additions}
        deletions={props.deletions}
      />
      {file.binary ? (
        <p className={DIFF_NOTE_CLASS}>Binary file, not shown.</p>
      ) : file.hunks.length === 0 ? (
        <p className={DIFF_NOTE_CLASS}>No line changes.</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="w-max min-w-full font-mono text-code-xs leading-5">
            {file.hunks.map((hunk, index) => (
              <DiffHunkRows
                key={`${String(index)}:${hunk.header}`}
                hunk={hunk}
                gutter={gutter}
                action={props.hunkAction?.(hunk, index) ?? null}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

export function DiffHunkRows(props: {
  readonly hunk: DiffHunk
  readonly gutter: CSSProperties
  readonly action?: ReactNode
}): ReactNode {
  const { hunk, gutter } = props
  return (
    <>
      <div
        data-diff-hunk=""
        className="flex items-center gap-2 bg-foreground/3 px-3 py-0.5 text-muted-foreground"
      >
        <span className="min-w-0 flex-1">{hunk.header}</span>
        {props.action === undefined || props.action === null ? null : (
          // Kept in view while the hunk scrolls sideways.
          <span className="sticky right-2 shrink-0 font-sans">{props.action}</span>
        )}
      </div>
      {hunk.lines.map((line, index) => (
        <div
          // Lines have no identity of their own; a hunk's lines never reorder.
          key={index}
          data-kind={line.kind}
          className={cn(
            'flex',
            line.kind === 'add' && 'bg-success/10',
            line.kind === 'del' && 'bg-destructive/10',
            line.kind === 'meta' && 'text-muted-foreground italic',
          )}
        >
          <span
            aria-hidden
            style={gutter}
            className="shrink-0 px-1 text-right text-muted-foreground/60 tabular-nums select-none"
          >
            {line.oldNumber ?? ''}
          </span>
          <span
            aria-hidden
            style={gutter}
            className="shrink-0 px-1 text-right text-muted-foreground/60 tabular-nums select-none"
          >
            {line.newNumber ?? ''}
          </span>
          <span
            className={cn(
              'w-4 shrink-0 text-center select-none',
              line.kind === 'add' && 'text-success',
              line.kind === 'del' && 'text-destructive',
            )}
          >
            {MARKER[line.kind]}
          </span>
          <span className="pr-4 whitespace-pre select-text">
            {line.text === '' ? ' ' : line.text}
          </span>
        </div>
      ))}
    </>
  )
}
