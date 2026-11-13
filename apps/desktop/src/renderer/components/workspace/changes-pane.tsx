import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { RefreshCw, SquareTerminal, X } from 'lucide-react'
import { type DiffScope } from '@adamant/desktop-contract'
import { useTabBodySelected } from '@/components/epic-canvas/canvas/tab-body-selected-context'
import { type WorkspaceActions } from '@/components/workspace/use-workspace-actions'
import {
  DIFF_NOTE_CLASS,
  DiffFileSection,
  scrollToDiffFile,
} from '@/components/workspace-shell/diff-view'
import { SettingsSegmentedControl } from '@/components/settings/controls/settings-segmented-control'
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useWorkspaceDiffQuery, useWorkspaceFilesRefresh } from '@/hooks/api/use-workspace-files'
import { useApplyHunk } from '@/hooks/api/use-workspace-git'
import { parseUnifiedDiff, type DiffFile, type DiffHunk } from '@/lib/diff/parse-unified-diff'
import { useChangesView, useWorkspaceViewStore } from '@/stores/workspace-view/workspace-view-store'

const SCOPE_OPTIONS = [
  { value: 'unstaged', label: 'Unstaged' },
  { value: 'staged', label: 'Staged' },
] as const satisfies ReadonlyArray<{ value: DiffScope; label: string }>

/**
 * The folder's diff: every changed file or one, on the unstaged side (untracked files
 * included) or the staged side. Each hunk of a modified file can be staged from the unstaged
 * side or unstaged from the staged side, one at a time; only the index changes.
 */
export function WorkspaceChangesPane(props: {
  readonly workspaceKey: string
  readonly folderPath: string
  readonly actions: WorkspaceActions
}): ReactNode {
  const { workspaceKey, folderPath } = props
  const view = useChangesView(workspaceKey)
  const setChangesView = useWorkspaceViewStore((state) => state.setChangesView)
  const reveal = useWorkspaceViewStore((state) => state.reveal)
  const clearReveal = useWorkspaceViewStore((state) => state.clearReveal)
  const visible = useTabBodySelected()
  // Read once the tab has been shown; a tab behind another keeps its last answer.
  const diff = useWorkspaceDiffQuery(folderPath, view.scope, view.path, visible)
  const refresh = useWorkspaceFilesRefresh()
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const text = diff.data?.diff ?? ''
  const files = useMemo(() => parseUnifiedDiff(text), [text])
  const applyHunk = useApplyHunk(folderPath)
  // A hunk can move alone only in a file git already tracks on both sides: a new, deleted,
  // renamed or binary file is staged whole from Changes.
  const hunkAction = (file: DiffFile) =>
    file.status !== 'modified' || file.binary || file.path === ''
      ? undefined
      : (hunk: DiffHunk, index: number) => (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="workspace-hunk-stage"
            disabled={applyHunk.isPending}
            aria-label={`${view.scope === 'staged' ? 'Unstage' : 'Stage'} change ${String(index + 1)} in ${file.path}`}
            onClick={() =>
              applyHunk.mutate({
                path: file.path,
                scope: view.scope,
                hunk: {
                  oldStart: hunk.oldStart,
                  newStart: hunk.newStart,
                  lines: hunk.lines.map((line) => ({ kind: line.kind, text: line.text })),
                },
              })
            }
            className="h-5 px-1.5 text-micro"
          >
            {view.scope === 'staged' ? 'Unstage' : 'Stage'}
          </Button>
        )

  useEffect(() => {
    if (reveal === null || reveal.scope !== workspaceKey || reveal.pane !== 'changes') return
    if (diff.data === undefined) return
    scrollToDiffFile(scrollerRef.current, reveal.target)
    clearReveal(reveal.nonce)
  }, [reveal, workspaceKey, diff.data, clearReveal])

  return (
    <div data-testid="workspace-changes-pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 px-2">
        <SettingsSegmentedControl
          value={view.scope}
          options={SCOPE_OPTIONS}
          onChange={(scope) => setChangesView(workspaceKey, { ...view, scope })}
          ariaLabel="Which side of the index"
          disabled={false}
        />
        {view.path === null ? (
          <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
            All files
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <StartTruncatedText className="block min-w-0 font-mono text-code-xs">
              {view.path}
            </StartTruncatedText>
            <TooltipWrapper label="Show every file" side="bottom" sideOffset={4} align="center">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Show every file"
                className="size-6"
                onClick={() => setChangesView(workspaceKey, { ...view, path: null })}
              >
                <X className="size-3.5" />
              </Button>
            </TooltipWrapper>
          </span>
        )}
        <TooltipWrapper label="Open in terminal here" side="bottom" sideOffset={4} align="end">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Open in terminal here"
            onClick={props.actions.newTerminal}
          >
            <SquareTerminal className="size-4" />
          </Button>
        </TooltipWrapper>
        <TooltipWrapper label="Refresh diff" side="bottom" sideOffset={4} align="end">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh diff"
            disabled={diff.isFetching}
            data-testid="workspace-diff-refresh"
            onClick={() => refresh(folderPath)}
          >
            {diff.isFetching ? (
              <AgentSpinningDots className={undefined} testId={undefined} variant="dots" />
            ) : (
              <RefreshCw className="size-4" />
            )}
          </Button>
        </TooltipWrapper>
      </div>
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto">
        {diff.isError ? (
          <p role="alert" className="px-3 py-3 text-ui-sm text-destructive">
            {diff.error.message}
          </p>
        ) : diff.data === undefined ? (
          <p className={DIFF_NOTE_CLASS}>Reading the diff…</p>
        ) : (
          <>
            {diff.data.truncated ? (
              <p
                role="note"
                className="border-b border-border/60 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground"
              >
                This diff passed 2 MB, so it stops early. Pick one file in Changes to see it whole.
              </p>
            ) : null}
            {text.trim() === '' ? (
              <p className={DIFF_NOTE_CLASS}>
                {view.scope === 'staged' ? 'Nothing is staged.' : 'No unstaged changes.'}
                {view.path === null ? null : ' Try the other side of the index.'}
              </p>
            ) : files.length === 0 ? (
              <pre className="overflow-x-auto px-3 py-3 font-mono text-code-xs leading-5 select-text">
                {text}
              </pre>
            ) : (
              files.map((file) => (
                <DiffFileSection
                  key={`${file.path}:${String(file.hunks[0]?.oldStart ?? 0)}`}
                  file={file}
                  additions={file.additions}
                  deletions={file.deletions}
                  hunkAction={hunkAction(file)}
                />
              ))
            )}
          </>
        )}
      </div>
    </div>
  )
}
