import { useMemo, useRef, useState } from 'react'
import { type DiffFile, type DiffLine, parseUnifiedDiff, toSplitRows } from '../../lib/diff'
import { CopyButton } from '../common/CopyButton'
import { ChevronDownIcon, ChevronRightIcon, FileCodeIcon } from '../ui/icons'

function splitPath(path: string) {
  const slash = path.lastIndexOf('/')
  return slash === -1
    ? { dir: '', base: path }
    : { dir: path.slice(0, slash + 1), base: path.slice(slash + 1) }
}

function DiffStat({ added, removed }: { added: number; removed: number }) {
  // Five blocks, like GitHub: the share of additions vs removals at a glance.
  const total = added + removed
  const green = total === 0 ? 0 : Math.round((added / total) * 5)
  return (
    <span className="diffstat" aria-label={`${added} added, ${removed} removed`}>
      <span className="tone-ok">+{added}</span>
      <span className="tone-bad">−{removed}</span>
      <span className="diffstat-bar" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} className={i < green ? 'is-add' : i < 5 && total > 0 ? 'is-del' : ''} />
        ))}
      </span>
    </span>
  )
}

function Unified({ file }: { file: DiffFile }) {
  return (
    <table className="diff-table">
      <tbody>
        {file.lines.map((line, i) => (
          <tr key={i} className={`dl dl-${line.kind}`}>
            <td className="dl-num">{line.oldNo ?? ''}</td>
            <td className="dl-num">{line.newNo ?? ''}</td>
            <td className="dl-sign">
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
            </td>
            <td className="dl-code">{line.text || ' '}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Cell({ line, side }: { line: DiffLine | null; side: 'old' | 'new' }) {
  if (!line) return <td colSpan={2} className="dl-blank" />
  const hunkOnRight = side === 'new' && line.kind === 'hunk'
  return (
    <>
      <td className={`dl-num dl-${line.kind}`}>
        {side === 'old' ? (line.oldNo ?? '') : (line.newNo ?? '')}
      </td>
      <td className={`dl-code dl-${hunkOnRight ? 'hunk' : line.kind}`}>
        {hunkOnRight ? ' ' : line.text || ' '}
      </td>
    </>
  )
}

function Split({ file }: { file: DiffFile }) {
  const rows = toSplitRows(file.lines)
  return (
    <table className="diff-table is-split">
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} className="dl">
            <Cell line={row.left} side="old" />
            <Cell line={row.right} side="new" />
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export interface ChangesViewProps {
  patch: string
  /** Shown when there is no patch: why, in one line. */
  emptyMessage: string
}

export function ChangesView({ patch, emptyMessage }: ChangesViewProps) {
  const files = useMemo(() => parseUnifiedDiff(patch), [patch])
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [activePath, setActivePath] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  if (files.length === 0) {
    return (
      <div className="empty-state is-tall">
        <FileCodeIcon size={24} />
        <p>No changes yet</p>
        <span>{emptyMessage}</span>
      </div>
    )
  }

  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)

  const jumpTo = (path: string) => {
    setActivePath(path)
    setCollapsed((c) => ({ ...c, [path]: false }))
    scroller.current
      ?.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`)
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  return (
    <div className="changes">
      <div className="changes-toolbar">
        <span className="changes-summary">
          {files.length} {files.length === 1 ? 'file' : 'files'} changed
        </span>
        <DiffStat added={added} removed={removed} />
        <div className="ml-auto flex items-center gap-2">
          <div className="segmented is-small" role="group" aria-label="Diff layout">
            {(['unified', 'split'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={mode === m ? 'is-on' : ''}
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
              >
                {m === 'unified' ? 'Unified' : 'Split'}
              </button>
            ))}
          </div>
          <CopyButton value={patch} label="patch" text="Copy patch" />
        </div>
      </div>

      <div className="changes-body">
        <nav className="file-tree" aria-label="Changed files">
          {files.map((file) => {
            const { dir, base } = splitPath(file.path)
            return (
              <button
                key={file.path}
                type="button"
                className={`file-tree-item ${activePath === file.path ? 'is-active' : ''}`}
                onClick={() => jumpTo(file.path)}
                title={file.path}
              >
                <FileCodeIcon size={14} />
                <span className="file-tree-name">
                  <span>{base}</span>
                  {dir && <small>{dir}</small>}
                </span>
                <span className="file-tree-stat">
                  <span className="tone-ok">+{file.added}</span>
                  <span className="tone-bad">−{file.removed}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="diff-scroll" ref={scroller}>
          {files.map((file) => {
            const isCollapsed = collapsed[file.path] === true
            const { dir, base } = splitPath(file.path)
            return (
              <section key={file.path} className="diff-file" data-file={file.path}>
                <header className="diff-file-head">
                  <button
                    type="button"
                    className="btn-ghost btn-icon"
                    onClick={() => setCollapsed((c) => ({ ...c, [file.path]: !isCollapsed }))}
                    aria-expanded={!isCollapsed}
                    aria-label={isCollapsed ? `Expand ${file.path}` : `Collapse ${file.path}`}
                  >
                    {isCollapsed ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
                  </button>
                  <span className="diff-file-path">
                    <span className="text-muted">{dir}</span>
                    {base}
                  </span>
                  <CopyButton value={file.path} label="file path" />
                  <DiffStat added={file.added} removed={file.removed} />
                </header>
                {!isCollapsed &&
                  (mode === 'unified' ? <Unified file={file} /> : <Split file={file} />)}
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
