import { eventLabel } from '../../lib/stages'
import { type AuditEvent } from '../../types/workbench'

// Placeholder owned by Yuvansh (status and timeline components). A plain list
// of audit events; his commit replaces it with the designed timeline.

export function RunTimeline({ events }: { events: AuditEvent[] }) {
  if (events.length === 0) return <p className="empty-state">No events yet.</p>
  return (
    <ol className="timeline">
      {events.map((ev) => (
        <li key={ev.id} className="timeline-item">
          <strong>{eventLabel(ev.eventType)}</strong> <code>{ev.eventType}</code>{' '}
          <time dateTime={ev.createdAt}>{new Date(ev.createdAt).toLocaleTimeString()}</time>
        </li>
      ))}
    </ol>
  )
}
