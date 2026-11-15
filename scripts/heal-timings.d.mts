export interface BreakdownResult {
  runId: string
  kind: string
  status: string
  totalDurationMs: number
  attemptsCount: number
  stages: Record<string, { durationMs: number; count: number }>
  sandbox: {
    totalDurationMs: number
    attempts: Array<{
      attemptNumber: number
      candidateHash?: string
      verdict: string
      exitCode?: number
      durationMs: number
      commands: string[]
    }>
  }
  model: {
    callCount: number
    durationMs: number
    usage: {
      inputTokens: number
      outputTokens: number
      cachedTokens: number
      reasoningTokens: number
    }
  }
}

export function formatDuration(ms: number | null | undefined): string
export function computeBreakdown(data: {
  run: Record<string, unknown>
  auditEvents?: Array<Record<string, unknown>>
  sandboxResults?: Array<Record<string, unknown>>
}): BreakdownResult
export function formatReport(breakdown: BreakdownResult): string
