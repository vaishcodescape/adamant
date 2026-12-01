import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { type LatestPatch } from '@adamant/desktop-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DIFF_NOTE_CLASS,
  DiffFileHeader,
  DiffFileSection,
  scrollToDiffFile,
} from '@/components/workspace-shell/diff-view'
import { parseUnifiedDiff } from '@/lib/diff/parse-unified-diff'
import { summarizeReviewPatch } from '@/lib/heals/review-packet'
import { useHealViewStore } from '@/stores/heals/heal-view-store'

interface HealChangesPaneProps {
  readonly runId: string
  /** The newest patch that passed the sandbox; null until one has. */
  readonly patch: LatestPatch | null
}

/**
 * The patch as a unified diff, one section per file. The pane scrolls down through the files
 * and each file scrolls sideways on its own, so a long line in one never widens the others.
 */
export function HealChangesPane(props: HealChangesPaneProps): ReactNode {
  const { patch, runId } = props
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null)
  const reveal = useHealViewStore((state) => state.reveal)
  const clearReveal = useHealViewStore((state) => state.clearReveal)
  const diff = patch?.diff ?? ''
  const files = useMemo(() => parseUnifiedDiff(diff), [diff])
  const patchSummary = useMemo(() => summarizeReviewPatch(patch), [patch])

  useEffect(() => {
    if (reveal === null || reveal.runId !== runId || reveal.pane !== 'changes') return
    scrollToDiffFile(scrollerRef.current, reveal.target)
    // Spent even when the file is not here, so it cannot fire against a later patch.
    clearReveal(reveal.nonce)
  }, [reveal, runId, clearReveal])

  if (patch === null) {
    return (
      <div
        data-testid="heal-changes-empty"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-ui-sm font-medium">No patch yet</p>
        <p className="text-ui-xs text-muted-foreground">
          The patch shows here once it has passed the sandbox.
        </p>
      </div>
    )
  }

  // The API counts every file even when it cuts the diff, so its numbers are the ones to show.
  const counted = new Map(patch.files.map((file) => [file.path, file]))
  const shown = new Set(files.map((file) => file.path))
  const cutOff = patch.files.filter((file) => !shown.has(file.path))

  return (
    <div ref={scrollerRef} data-testid="heal-changes" className="min-h-0 flex-1 overflow-y-auto">
      {patchSummary.fileCount > 0 ? (
        <section
          aria-label="Patch summary and file navigation"
          data-testid="heal-changes-summary"
          className="flex flex-col gap-2 border-b border-border/60 bg-background/80 px-3 py-2.5 text-ui-xs"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" size="xs">
              {patchSummary.fileCount} {patchSummary.fileCount === 1 ? 'file' : 'files'} · +
              {patchSummary.addedLines} −{patchSummary.removedLines}
            </Badge>
            <Badge variant={patchSummary.withinBoundedLimits ? 'success' : 'warning'} size="xs">
              {patchSummary.withinBoundedLimits
                ? `Within bounded guidelines (<= ${patchSummary.boundedFilesLimit} files / <= ${patchSummary.boundedLinesLimit} lines)`
                : 'Exceeds bounded size guidelines'}
            </Badge>
            <Badge
              variant={patchSummary.protectedFilesTouched.length === 0 ? 'success' : 'destructive'}
              size="xs"
            >
              {patchSummary.protectedFilesTouched.length === 0
                ? 'Protected paths: None touched'
                : `Protected paths touched: ${patchSummary.protectedFilesTouched.length}`}
            </Badge>
          </div>
          <nav aria-label="Changed files navigation" className="flex flex-wrap gap-1.5">
            {patchSummary.files.map((item) => (
              <Button
                key={item.path}
                type="button"
                size="xs"
                variant={selectedFilePath === item.path ? 'secondary' : 'outline'}
                onClick={() => {
                  setSelectedFilePath(item.path)
                  scrollToDiffFile(scrollerRef.current, item.path)
                }}
              >
                <span className="font-mono">{item.path}</span>
                <span className="text-muted-foreground tabular-nums">
                  +{item.additions} −{item.deletions}
                </span>
                {item.protectedCategory ? (
                  <Badge variant="destructive" size="xs">
                    {item.protectedCategory}
                  </Badge>
                ) : null}
              </Button>
            ))}
          </nav>
        </section>
      ) : null}
      {patch.truncated ? (
        <p
          role="note"
          data-testid="heal-changes-truncated"
          className="border-b border-border/60 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground"
        >
          This patch is too large to show in full, so the diff below stops early.
          {cutOff.length === 0
            ? ' The file counts still cover the whole patch.'
            : ` ${String(cutOff.length)} more ${cutOff.length === 1 ? 'file is' : 'files are'} listed at the end without their lines.`}
        </p>
      ) : null}
      {files.length === 0 && cutOff.length === 0 ? (
        diff.trim() === '' ? (
          <p className={DIFF_NOTE_CLASS}>This patch changes no files.</p>
        ) : (
          // A diff this parser cannot split is still the patch: show it as it came.
          <pre className="overflow-x-auto px-3 py-3 font-mono text-code-xs leading-5 select-text">
            {diff}
          </pre>
        )
      ) : null}
      {files.map((file) => {
        const count = counted.get(file.path)
        return (
          <DiffFileSection
            // A diff can name the same path twice (a mode change, then an edit).
            key={`${file.path}:${String(file.hunks[0]?.oldStart ?? 0)}`}
            file={file}
            additions={count?.additions ?? file.additions}
            deletions={count?.deletions ?? file.deletions}
          />
        )
      })}
      {cutOff.map((file) => (
        <section
          key={file.path}
          data-file-path={file.path}
          aria-label={file.path}
          className="border-b border-border/60"
        >
          <DiffFileHeader
            path={file.path}
            previousPath={null}
            status={null}
            additions={file.additions}
            deletions={file.deletions}
          />
          <p className={DIFF_NOTE_CLASS}>Not shown: the diff was cut before this file.</p>
        </section>
      ))}
    </div>
  )
}
