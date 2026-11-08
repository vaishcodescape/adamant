import { type ApiRunDetail } from '@adamant/shared'

// One definition for both processes: the shapes main validates are the shapes the UI renders.
export type {
  RunStatus,
  RunSummary,
  AuditEvent,
  Repository as RepositoryItem,
  UserSettings,
  ActivityMessage,
} from '@adamant/shared'

/**
 * What the workbench shows beside the audit trail. The API's run detail has no
 * such field yet: patch, logs and PR link live in `patch_attempts`,
 * `sandbox_results` and `pr_publications`, which GET /runs/:id does not return.
 * Only demo runs carry it today.
 */
export interface RunEvidence {
  baselineFailure?: string
  candidatePatch?: string
  dockerValidationPassed?: boolean
  independentCheckPassed?: boolean
  prUrl?: string
}

export interface RunDetail extends ApiRunDetail {
  evidence?: RunEvidence
}

/** Computed in the renderer from the run list; the API has no metrics route. */
export interface SystemMetrics {
  totalRuns: number
  successRate: string
  activeSandboxes: number
  medianDuration: string
}
