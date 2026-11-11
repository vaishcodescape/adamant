import { useMemo, type ReactNode } from 'react'
import { Copy, FolderOpen, RefreshCw } from 'lucide-react'
import { WORKSPACE_FILE_MAX_BYTES } from '@adamant/shared'
import { useCopyText } from '@/components/auth/use-copy-text'
import { Button } from '@/components/ui/button'
import { StartTruncatedText } from '@/components/ui/start-truncated-text'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'
import { useWorkspaceFileQuery, useWorkspaceFileReveal } from '@/hooks/api/use-workspace-files'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const LIMIT_LABEL = formatSize(WORKSPACE_FILE_MAX_BYTES)

function PaneNote(props: { readonly title: string; readonly note: string }): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
      <p className="text-ui-sm font-medium">{props.title}</p>
      <p className="text-ui-xs text-pretty text-muted-foreground">{props.note}</p>
    </div>
  )
}

/**
 * One file of the folder, read-only, with line numbers. Text up to 512 KB is shown; a larger
 * file or a binary one says so, and can still be shown in the file manager.
 */
export function WorkspaceFilePane(props: {
  readonly folderPath: string
  readonly path: string
}): ReactNode {
  const { folderPath, path } = props
  const file = useWorkspaceFileQuery(folderPath, path)
  const reveal = useWorkspaceFileReveal()
  const { copied, copy } = useCopyText()
  const content = file.data
  const lines = useMemo(() => {
    if (content?.state !== 'text') return []
    const text = content.text.endsWith('\n') ? content.text.slice(0, -1) : content.text
    return text.split('\n')
  }, [content])
  const gutter = { width: `${String(String(Math.max(lines.length, 1)).length + 2)}ch` }
  const absolute =
    content !== undefined && content.state !== 'missing' ? content.absolutePath : null

  return (
    <div data-testid="workspace-file-pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <StartTruncatedText className="block min-w-0 flex-1 font-mono text-code-xs select-text">
          {path}
        </StartTruncatedText>
        {content !== undefined && content.state !== 'missing' ? (
          <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
            {formatSize(content.size)}
          </span>
        ) : null}
        <TooltipWrapper
          label={copied ? 'Copied' : 'Copy path'}
          side="bottom"
          sideOffset={4}
          align="end"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy path"
            disabled={absolute === null}
            onClick={() => {
              if (absolute !== null) copy(absolute)
            }}
          >
            <Copy className="size-4" />
          </Button>
        </TooltipWrapper>
        <TooltipWrapper label="Reveal in file manager" side="bottom" sideOffset={4} align="end">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Reveal in file manager"
            disabled={absolute === null}
            onClick={() => reveal(folderPath, path)}
          >
            <FolderOpen className="size-4" />
          </Button>
        </TooltipWrapper>
        <TooltipWrapper label="Read again" side="bottom" sideOffset={4} align="end">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Read the file again"
            disabled={file.isFetching}
            onClick={() => void file.refetch()}
          >
            <RefreshCw className="size-4" />
          </Button>
        </TooltipWrapper>
      </div>
      {file.isError ? (
        <PaneNote title="This file could not be read" note={file.error.message} />
      ) : content === undefined ? (
        <PaneNote title="Reading…" note={path} />
      ) : content.state === 'missing' ? (
        <PaneNote
          title="Not on disk"
          note="Git still lists this file, but it has been deleted and the deletion is not committed."
        />
      ) : content.state === 'too-large' ? (
        <PaneNote
          title="Too large to show"
          note={`This file is ${formatSize(content.size)}. Files up to ${LIMIT_LABEL} are shown here.`}
        />
      ) : content.state === 'binary' ? (
        <PaneNote title="Binary file" note="This file is not text, so it is not shown here." />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="w-max min-w-full py-1 font-mono text-code-xs leading-5">
            {lines.map((line, index) => (
              // Lines have no identity of their own, and the file is read whole each time.
              <div key={index} className="flex">
                <span
                  aria-hidden
                  style={gutter}
                  className="shrink-0 px-1 text-right text-muted-foreground/60 tabular-nums select-none"
                >
                  {index + 1}
                </span>
                <span className="pr-4 pl-3 whitespace-pre select-text">
                  {line === '' ? ' ' : line}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
