import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { repositoryLabel } from '../../lib/runs'
import { relativeTime } from '../../services/api'
import { type RepositoryItem, type RunSummary } from '../../types/workbench'
import { type NavView } from '../../lib/nav'
import { StatusIcon } from '../runs/StatusIcon'
import { ChevronRightIcon, PlayIcon, SearchIcon } from '../ui/icons'

export interface CommandPaletteProps {
  isOpen: boolean
  onClose: () => void
  runs: RunSummary[]
  repositories: RepositoryItem[]
  onSelectRun: (id: string) => void
  onNavigate: (view: NavView) => void
  onTriggerQuickRepair: () => void
}

type Item =
  | { kind: 'action'; id: string; label: string; hint: string; run: () => void }
  | { kind: 'run'; id: string; run: () => void; summary: RunSummary; repo: string }

const PAGES: { view: NavView; label: string }[] = [
  { view: 'dashboard', label: 'Overview' },
  { view: 'runs', label: 'Runs & diffs' },
  { view: 'activity', label: 'Activity' },
  { view: 'evidence', label: 'Audit log' },
  { view: 'sandboxes', label: 'Sandbox' },
  { view: 'settings', label: 'Settings' },
]

export function CommandPalette(props: CommandPaletteProps) {
  // Mounting the body only while open resets the query and the highlight each time.
  if (!props.isOpen) return null
  return <PaletteBody {...props} />
}

function PaletteBody({
  onClose,
  runs,
  repositories,
  onSelectRun,
  onNavigate,
  onTriggerQuickRepair,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const q = query.trim().toLowerCase()
  const actions: Item[] = [
    {
      kind: 'action',
      id: 'trigger',
      label: 'Start a repair',
      hint: 'Action',
      run: onTriggerQuickRepair,
    },
    ...PAGES.map((p): Item => ({
      kind: 'action',
      id: `go-${p.view}`,
      label: `Go to ${p.label}`,
      hint: 'Page',
      run: () => onNavigate(p.view),
    })),
  ]
  const matchingRuns = runs
    .map((summary) => ({ summary, repo: repositoryLabel(repositories, summary.repositoryId) }))
    .filter(({ summary, repo }) =>
      [summary.id, summary.sourceSha, summary.status, repo].some((v) =>
        v.toLowerCase().includes(q),
      ),
    )
    .slice(0, 8)

  const items: Item[] = [
    ...actions.filter((a) => a.kind === 'action' && a.label.toLowerCase().includes(q)),
    ...matchingRuns.map(({ summary, repo }): Item => ({
      kind: 'run',
      id: summary.id,
      summary,
      repo,
      run: () => onSelectRun(summary.id),
    })),
  ]

  const highlighted = Math.min(activeIndex, Math.max(items.length - 1, 0))
  const firstRun = items.findIndex((i) => i.kind === 'run')

  const choose = (item: Item | undefined) => {
    if (!item) return
    item.run()
    onClose()
  }

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex(items.length === 0 ? 0 : (highlighted + 1) % items.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex(items.length === 0 ? 0 : (highlighted - 1 + items.length) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(items[highlighted])
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <label className="palette-search">
          <SearchIcon size={16} />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="Search runs, repositories or pages"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
          />
          <kbd>Esc</kbd>
        </label>

        <div className="palette-list" id="palette-list" ref={listRef} role="listbox">
          {items.length === 0 && <div className="empty-state">No matches for “{query}”</div>}

          {items.map((item, index) => {
            const common = {
              type: 'button' as const,
              role: 'option',
              'aria-selected': index === highlighted,
              className: `palette-item ${index === highlighted ? 'is-active' : ''}`,
              'data-index': index,
              onMouseMove: () => setActiveIndex(index),
              onClick: () => choose(item),
            }
            const heading =
              index === 0 && item.kind === 'action' ? (
                <div className="palette-heading">Actions</div>
              ) : index === firstRun ? (
                <div className="palette-heading">Runs</div>
              ) : null

            if (item.kind === 'action') {
              return (
                <div key={item.id}>
                  {heading}
                  <button {...common}>
                    {item.id === 'trigger' ? (
                      <PlayIcon size={14} className="tone-accent" />
                    ) : (
                      <ChevronRightIcon size={14} />
                    )}
                    <span>{item.label}</span>
                    <span className="palette-hint">{item.hint}</span>
                  </button>
                </div>
              )
            }

            return (
              <div key={item.id}>
                {heading}
                <button {...common}>
                  <StatusIcon status={item.summary.status} size={14} />
                  <span className="truncate">{item.repo}</span>
                  <code className="text-muted">{item.summary.sourceSha.slice(0, 7)}</code>
                  <span className="palette-hint">{relativeTime(item.summary.createdAt)}</span>
                </button>
              </div>
            )
          })}
        </div>

        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  )
}
