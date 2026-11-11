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
 * What only demo runs carry. GET /runs/:id now returns the patch, the sandbox
 * verdicts and the pull request (`latestPatch`, `sandboxResults`,
 * `prPublication`); it still has no failure log, so `baselineFailure` is the one
 * field here the heal view reads.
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
