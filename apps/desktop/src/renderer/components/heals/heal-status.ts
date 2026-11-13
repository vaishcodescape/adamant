import { type RunStatus, type SandboxVerdict } from '@adamant/desktop-contract'

/** Human words for each status, used everywhere a status is shown. */
export const HEAL_STATUS_LABEL: Readonly<Record<RunStatus, string>> = {
  queued: 'Queued',
  running: 'Running',
  report_only: 'Report only',
  awaiting_hitl: 'Needs review',
  changes_requested: 'Changes requested',
  publishing: 'Publishing',
  succeeded: 'Merged',
  aborted: 'Aborted',
  failed: 'Failed',
}

export type HealTone = 'working' | 'attention' | 'success' | 'failure' | 'quiet'

export function healTone(status: RunStatus): HealTone {
  switch (status) {
    case 'queued':
    case 'running':
    case 'publishing':
      return 'working'
    case 'awaiting_hitl':
    case 'changes_requested':
      return 'attention'
    case 'succeeded':
      return 'success'
    case 'failed':
    case 'aborted':
      return 'failure'
    case 'report_only':
      return 'quiet'
  }
}

/** The role colours of the status vocabulary, as text and tint classes. */
export const HEAL_TONE_CLASS: Readonly<Record<HealTone, string>> = {
  working: 'bg-info/15 text-info-foreground',
  attention: 'bg-warning/15 text-warning-foreground',
  success: 'bg-success/15 text-success-foreground',
  failure: 'bg-destructive/10 text-destructive',
  quiet: 'bg-foreground/8 text-muted-foreground',
}

/** The pipeline's stages, in order; a heal's pips are drawn from these. */
export const HEAL_STAGES = [
  'Retrieve',
  'Diagnose',
  'Patch',
  'Sandbox',
  'Pull request',
  'Merge',
] as const

/** The working line's verb per stage, a present participle such as "Diagnosing…". */
export const HEAL_STAGE_VERBS: ReadonlyArray<string> = [
  'Retrieving',
  'Diagnosing',
  'Patching',
  'Proving',
  'Publishing',
  'Merging',
]

/** What the sandbox said about one attempt, in words. */
export const SANDBOX_VERDICT_LABEL: Readonly<Record<SandboxVerdict, string>> = {
  pass: 'Passed',
  fail: 'Failed',
  timeout: 'Timed out',
  error: 'Errored',
}

/** A timeout is the sandbox running out of time, not the patch being proven wrong. */
export function sandboxVerdictTone(verdict: SandboxVerdict): HealTone {
  switch (verdict) {
    case 'pass':
      return 'success'
    case 'timeout':
      return 'attention'
    case 'fail':
    case 'error':
      return 'failure'
  }
}
