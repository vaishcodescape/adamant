import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { FileCode2, GitPullRequestArrow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DiffFileHeader, DiffHunkRows } from '@/components/workspace-shell/diff-view'
import { parseUnifiedDiff, type DiffFile } from '@/lib/diff/parse-unified-diff'
import {
  applyProposalFile,
  undoProposalFile,
  unsupportedReason,
  type ProposalOutcome,
} from '@/lib/editor/apply-proposal'
import { cn } from '@/lib/utils'

/**
 * The changes an agent turn proposed, before any of them touch the folder. Each hunk can be
 * left out; each file can be opened in the editor for an inline review (nothing is written
 * until the person saves) or applied straight to disk with the save's revision check.
 */
export function AgentProposal(props: {
  readonly folderPath: string
  /** The turn's message id: a new turn starts a fresh review. */
  readonly turnId: string
  readonly patch: string
  readonly onOpenFile: (path: string) => void
}): ReactNode {
  const files = useMemo(() => parseUnifiedDiff(props.patch), [props.patch])
  return <ProposalBody key={props.turnId} {...props} files={files} />
}

function withoutKey<Value>(
  record: Readonly<Record<number, Value>>,
  key: number,
): Readonly<Record<number, Value>> {
  return Object.fromEntries(Object.entries(record).filter(([id]) => id !== String(key)))
}

type Chosen = Readonly<Record<number, ReadonlySet<number>>>

function allChosen(files: ReadonlyArray<DiffFile>): Chosen {
  const chosen: Record<number, ReadonlySet<number>> = {}
  files.forEach((file, index) => {
    chosen[index] = new Set(file.hunks.map((_, hunk) => hunk))
  })
  return chosen
}

function ProposalBody(props: {
  readonly folderPath: string
  readonly files: ReadonlyArray<DiffFile>
  readonly onOpenFile: (path: string) => void
}): ReactNode {
  const { files, folderPath } = props
  const [chosen, setChosen] = useState<Chosen>(() => allChosen(files))
  const [outcomes, setOutcomes] = useState<Readonly<Record<number, ProposalOutcome>>>({})
  const [busy, setBusy] = useState(false)
  const [undoErrors, setUndoErrors] = useState<Readonly<Record<number, string>>>({})

  const toggle = (file: number, hunk: number): void =>
    setChosen((current) => {
      const next = new Set(current[file] ?? [])
      if (next.has(hunk)) next.delete(hunk)
      else next.add(hunk)
      return { ...current, [file]: next }
    })

  const run = async (indexes: ReadonlyArray<number>, review: boolean): Promise<void> => {
    setBusy(true)
    try {
      for (const index of indexes) {
        const file = files[index]
        if (file === undefined) continue
        const outcome = await applyProposalFile(
          folderPath,
          file,
          chosen[index] ?? new Set(),
          review,
        )
        setOutcomes((current) => ({ ...current, [index]: outcome }))
        if (outcome.status === 'in-editor') props.onOpenFile(file.path)
      }
    } finally {
      setBusy(false)
    }
  }

  /** Puts written files back, newest last-applied first; a refused one keeps its outcome. */
  const undo = async (indexes: ReadonlyArray<number>): Promise<void> => {
    setBusy(true)
    try {
      for (const index of [...indexes].reverse()) {
        const outcome = outcomes[index]
        if (outcome?.status !== 'written') continue
        const error = await undoProposalFile(folderPath, outcome.undo)
        if (error === null) {
          setOutcomes((current) => withoutKey(current, index))
        }
        setUndoErrors((current) =>
          error === null ? withoutKey(current, index) : { ...current, [index]: error },
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const written = files
    .map((_file, index) => index)
    .filter((index) => outcomes[index]?.status === 'written')
  const pending = files
    .map((file, index) => ({ file, index }))
    .filter(
      ({ file, index }) =>
        unsupportedReason(file) === null &&
        (chosen[index]?.size ?? 0) > 0 &&
        outcomes[index]?.status !== 'written' &&
        outcomes[index]?.status !== 'in-editor',
    )
    .map(({ index }) => index)
  const hunkTotal = files.reduce((sum, _file, index) => sum + (chosen[index]?.size ?? 0), 0)

  return (
    <section
      data-testid="agent-proposal"
      aria-label="Proposed changes"
      className="flex flex-col overflow-hidden rounded-lg border border-border/70"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-card/50 px-3 py-2">
        <GitPullRequestArrow aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h3 className="text-ui-sm font-medium">Proposed changes</h3>
          <p className="text-ui-xs text-muted-foreground">
            {written.length > 0
              ? `${String(written.length)} ${written.length === 1 ? 'file' : 'files'} applied on disk. `
              : 'Nothing is applied yet. '}
            {String(hunkTotal)} {hunkTotal === 1 ? 'change' : 'changes'} chosen in{' '}
            {String(files.length)} {files.length === 1 ? 'file' : 'files'}.
          </p>
        </div>
        {written.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="agent-proposal-undo"
            disabled={busy}
            onClick={() => void undo(written)}
          >
            Undo applied
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          data-testid="agent-proposal-apply"
          disabled={busy || pending.length === 0}
          onClick={() => void run(pending, false)}
        >
          Apply chosen
        </Button>
      </header>
      {files.map((file, index) => (
        <ProposalFile
          key={`${String(index)}:${file.path}`}
          file={file}
          chosen={chosen[index] ?? new Set()}
          outcome={outcomes[index] ?? null}
          busy={busy}
          onToggle={(hunk) => toggle(index, hunk)}
          onReview={() => void run([index], true)}
          undoError={undoErrors[index] ?? null}
          onUndo={() => void undo([index])}
        />
      ))}
    </section>
  )
}

function OutcomeNote(props: { readonly outcome: ProposalOutcome | null }): ReactNode {
  const { outcome } = props
  if (outcome === null) return null
  const missed =
    outcome.status !== 'not-applied' && outcome.failed > 0
      ? ` ${String(outcome.failed)} did not fit the file as it is now and were left out.`
      : ''
  const text =
    outcome.status === 'in-editor'
      ? `In the editor for review, not saved.${missed}`
      : outcome.status === 'written'
        ? `Applied to the file on disk.${missed}`
        : outcome.reason
  return (
    <p
      role="status"
      className={cn(
        'px-3 py-1.5 text-ui-xs text-pretty',
        outcome.status === 'not-applied' ? 'text-destructive' : 'text-success',
      )}
    >
      {text}
    </p>
  )
}

function ProposalFile(props: {
  readonly file: DiffFile
  readonly chosen: ReadonlySet<number>
  readonly outcome: ProposalOutcome | null
  readonly busy: boolean
  readonly onToggle: (hunk: number) => void
  readonly onReview: () => void
  readonly undoError: string | null
  readonly onUndo: () => void
}): ReactNode {
  const { file, chosen, outcome } = props
  const unsupported = unsupportedReason(file)
  const done = outcome?.status === 'written' || outcome?.status === 'in-editor'
  let highest = 1
  for (const hunk of file.hunks)
    highest = Math.max(highest, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines)
  const gutter: CSSProperties = { width: `${String(String(highest).length + 2)}ch` }
  return (
    <div
      data-file-path={file.path}
      className="@container border-b border-border/60 last:border-b-0"
    >
      <div className="flex items-center">
        <div className="min-w-0 flex-1">
          <DiffFileHeader
            path={file.path}
            previousPath={file.previousPath}
            status={file.status}
            additions={file.additions}
            deletions={file.deletions}
          />
        </div>
        {unsupported === null && file.status !== 'added' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="mr-2 shrink-0"
            disabled={props.busy || done || chosen.size === 0}
            onClick={props.onReview}
          >
            <FileCode2 data-icon="inline-start" />
            Review in editor
          </Button>
        ) : null}
      </div>
      {unsupported !== null ? (
        <p className="px-3 py-2 text-ui-xs text-muted-foreground">{unsupported}</p>
      ) : null}
      <OutcomeNote outcome={outcome} />
      {outcome?.status === 'written' ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={props.busy}
            onClick={props.onUndo}
          >
            {file.status === 'added' ? 'Undo (move to Trash)' : 'Undo'}
          </Button>
          {props.undoError === null ? null : (
            <span role="alert" className="text-ui-xs text-destructive">
              {props.undoError}
            </span>
          )}
        </div>
      ) : null}
      {unsupported === null ? (
        <div className="overflow-x-auto">
          <div className="w-max min-w-full font-mono text-code-xs leading-5">
            {file.hunks.map((hunk, index) => (
              <div
                key={`${String(index)}:${hunk.header}`}
                className={cn(!chosen.has(index) && 'opacity-45')}
              >
                <label className="sticky left-0 flex w-fit cursor-pointer items-center gap-2 px-3 pt-1.5 font-sans text-ui-xs text-muted-foreground">
                  <Checkbox
                    checked={chosen.has(index)}
                    disabled={props.busy || done}
                    onCheckedChange={() => props.onToggle(index)}
                    aria-label={`Include the change at ${hunk.header}`}
                  />
                  Include this change
                </label>
                <DiffHunkRows hunk={hunk} gutter={gutter} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
