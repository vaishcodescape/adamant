import { useEffect, useState } from 'react'
import { eventLabel } from '../lib/stages'
import { relativeTime } from '../services/api'
import { useData } from '../services/data-context'
import { type ActivityMessage } from '../types/workbench'
import { ActivityIcon } from '../components/ui/icons'

interface Entry extends ActivityMessage {
  at: string
}

const MAX_ENTRIES = 300

export interface ActivityStreamPageProps {
  title?: string
  subtitle?: string
  /** Only `audit:` events (the audit log) or everything. */
  only?: 'audit'
}

function summary(entry: Entry): string {
  const d = entry.data
  const parts: string[] = []
  const runId = d.run_id ?? d.runId
  if (typeof runId === 'string') parts.push(runId)
  for (const key of ['verdict', 'conclusion', 'action', 'repository', 'reason', 'error']) {
    const v = d[key]
    if (typeof v === 'string') parts.push(`${key} ${v}`)
  }
  return parts.join(' · ')
}

export function ActivityStreamPage({
  title = 'Activity',
  subtitle = 'Webhook deliveries and run events as they happen.',
  only,
}: ActivityStreamPageProps) {
  const client = useData()
  const [entries, setEntries] = useState<Entry[]>([])
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (paused) return
    return client.subscribeActivity((message, at) => {
      setEntries((list) => {
        if (list.some((e) => e.id === message.id)) return list
        return [{ ...message, at }, ...list].slice(0, MAX_ENTRIES)
      })
    })
  }, [client, paused])

  const shown = only ? entries.filter((e) => e.type.startsWith(`${only}:`)) : entries

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-sub">{subtitle}</p>
        </div>
        <div className="page-actions">
          <span className={`conn ${client.source === 'live' && !paused ? 'is-live' : 'is-demo'}`}>
            <span className="conn-dot" aria-hidden="true" />
            {client.source === 'demo' ? 'Sample events' : paused ? 'Paused' : 'Streaming'}
          </span>
          {client.source === 'live' && (
            <button type="button" className="btn-secondary" onClick={() => setPaused((p) => !p)}>
              {paused ? 'Resume' : 'Pause'}
            </button>
          )}
        </div>
      </header>

      <section className="panel is-flush">
        {shown.length === 0 ? (
          <div className="empty-state is-tall">
            <ActivityIcon size={22} />
            <p>Waiting for events</p>
            <span>Events arrive when GitHub sends a webhook or a run moves to its next step.</span>
          </div>
        ) : (
          <ol className="feed">
            {shown.map((entry) => {
              const [kind] = entry.type.split(':')
              const name = entry.type.slice((kind?.length ?? 0) + 1)
              return (
                <li key={entry.id} className="feed-item">
                  <span className={`feed-kind is-${kind}`}>
                    {kind === 'webhook' ? 'GitHub' : 'Run'}
                  </span>
                  <div className="feed-main">
                    <span className="feed-title">{eventLabel(name || entry.type)}</span>
                    <span className="feed-sub">{summary(entry) || entry.type}</span>
                  </div>
                  <time className="feed-time" dateTime={entry.at} title={entry.at}>
                    {relativeTime(entry.at)}
                  </time>
                </li>
              )
            })}
          </ol>
        )}
      </section>
    </div>
  )
}
