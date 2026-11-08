import { STATUS_LABEL } from '../../services/api'
import { statusTone } from '../../lib/runs'
import { type RunStatus } from '../../types/workbench'

// Placeholder owned by Yuvansh (status components). Shows the status as text;
// his commit replaces it with icons. Keep both exports and their props.

export function StatusIcon({ status }: { status: RunStatus; size?: number }) {
  return (
    <span
      className={`status-icon tone-${statusTone(status)}`}
      role="img"
      aria-label={STATUS_LABEL[status]}
    >
      ●
    </span>
  )
}

export function StatusBadge({ status }: { status: RunStatus }) {
  return <span className={`status-badge tone-${statusTone(status)}`}>{STATUS_LABEL[status]}</span>
}
