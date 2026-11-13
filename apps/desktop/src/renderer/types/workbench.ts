import { type ApiRunDetail } from '@adamant/desktop-contract'

// One definition for both processes: the shapes main validates are the shapes the UI renders.
export type {
  RunStatus,
  RunSummary,
  AuditEvent,
  Repository as RepositoryItem,
  UserSettings,
  ActivityMessage,
} from '@adamant/desktop-contract'

/** GET /runs/:id: the run, its audit trail, the sandbox verdicts, the patch and the PR. */
export type RunDetail = ApiRunDetail

/** Computed in the renderer from the run list; the API has no metrics route. */
export interface SystemMetrics {
  totalRuns: number
  successRate: string
  activeSandboxes: number
  medianDuration: string
}
