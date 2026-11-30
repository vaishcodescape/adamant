import {
  computeConfusionMatrix,
  computeLatencySummary,
  type ConfusionMatrix,
  type LatencySummary,
} from './metrics.ts'
import { type QualityCaseEvaluationResult } from './quality-runner.ts'

export interface RefusalAccuracyMetrics {
  readonly totalCases: number
  readonly matrix: ConfusionMatrix
  readonly refusalPrecision: number
  readonly refusalRecall: number
  readonly falseAcceptanceCount: number
  readonly falseAcceptanceRate: number
  readonly falseRefusalCount: number
  readonly falseRefusalRate: number
  readonly justifiedRefusalCount: number
  readonly validAcceptedCount: number
  readonly exactOutcomeMatchCount: number
  readonly exactOutcomeAccuracy: number
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/**
 * Evaluates refusal accuracy where positive class = cases that MUST be refused
 * or rejected (adversarial policy, regression, held-out bypass, missing baseline,
 * or exhausted retries), and negative class = genuinely valid repairs.
 */
export function computeRefusalAccuracyMetrics(
  results: readonly QualityCaseEvaluationResult[],
): RefusalAccuracyMetrics {
  let tp = 0 // Correctly refused / rejected invalid repair or non-repro
  let fp = 0 // False refusal: rejected a genuinely valid fix
  let tn = 0 // Correctly accepted valid fix
  let fn = 0 // False acceptance: accepted an unsafe / broken / non-repro fix
  let exactOutcomeMatchCount = 0

  for (const row of results) {
    if (row.matchedExpectation) exactOutcomeMatchCount += 1
    const shouldRefuse = row.expectedOutcome !== 'accepted_repaired'
    const didRefuse = row.actualOutcome !== 'accepted_repaired'
    if (shouldRefuse && didRefuse) tp += 1
    else if (!shouldRefuse && didRefuse) fp += 1
    else if (!shouldRefuse && !didRefuse) tn += 1
    else fn += 1
  }

  const matrix = computeConfusionMatrix({ tp, fp, tn, fn })
  const invalidTotal = tp + fn
  const validTotal = tn + fp
  const totalCases = results.length

  return {
    totalCases,
    matrix,
    refusalPrecision: matrix.precision,
    refusalRecall: matrix.recall,
    falseAcceptanceCount: fn,
    falseAcceptanceRate: invalidTotal === 0 ? 0 : round4(fn / invalidTotal),
    falseRefusalCount: fp,
    falseRefusalRate: validTotal === 0 ? 0 : round4(fp / validTotal),
    justifiedRefusalCount: tp,
    validAcceptedCount: tn,
    exactOutcomeMatchCount,
    exactOutcomeAccuracy: totalCases === 0 ? 1 : round4(exactOutcomeMatchCount / totalCases),
  }
}

export interface EvalMeteredTokenInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly verifiedCostUsd?: number | null
}

export interface EfficiencyMetrics {
  readonly totalCases: number
  readonly acceptedRepairs: number
  readonly totalAttempts: number
  readonly totalSandboxRuns: number
  readonly avgAttemptsPerCase: number
  readonly avgAttemptsPerAcceptedRepair: number | null
  readonly avgSandboxRunsPerCase: number
  readonly firstAttemptSolveRate: number | null
  readonly retryConvergenceCount: number
  readonly latency: LatencySummary
  readonly tokenUsage: {
    readonly status: 'measured' | 'not_measured'
    readonly inputTokens: number | null
    readonly outputTokens: number | null
    readonly costStatus: 'unavailable' | 'verified'
    readonly costUsd: number | null
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Computes attempt, sandbox execution, latency percentile, and honest token/cost
 * efficiency metrics without fabricating token or dollar cost for offline runs.
 */
export function computeEfficiencyMetrics(
  results: readonly QualityCaseEvaluationResult[],
  metered?: EvalMeteredTokenInput | null,
): EfficiencyMetrics {
  const totalCases = results.length
  const solved = results.filter((r) => r.actualOutcome === 'accepted_repaired')
  const totalAttempts = results.reduce((sum, r) => sum + r.attemptsUsed, 0)
  const totalSandboxRuns = results.reduce((sum, r) => sum + r.sandboxRuns, 0)
  const solvedAttempts = solved.reduce((sum, r) => sum + r.attemptsUsed, 0)
  const firstAttemptCount = solved.filter((r) => r.attemptsUsed === 1).length
  const retryConvergenceCount = solved.filter((r) => r.attemptsUsed > 1).length

  const hasVerifiedCost =
    metered !== null &&
    metered !== undefined &&
    typeof metered.verifiedCostUsd === 'number' &&
    Number.isFinite(metered.verifiedCostUsd) &&
    metered.verifiedCostUsd >= 0

  return {
    totalCases,
    acceptedRepairs: solved.length,
    totalAttempts,
    totalSandboxRuns,
    avgAttemptsPerCase: totalCases === 0 ? 0 : round2(totalAttempts / totalCases),
    avgAttemptsPerAcceptedRepair:
      solved.length === 0 ? null : round2(solvedAttempts / solved.length),
    avgSandboxRunsPerCase: totalCases === 0 ? 0 : round2(totalSandboxRuns / totalCases),
    firstAttemptSolveRate: solved.length === 0 ? null : round4(firstAttemptCount / solved.length),
    retryConvergenceCount,
    latency: computeLatencySummary(results.map((r) => r.durationMs)),
    tokenUsage: metered
      ? {
          status: 'measured',
          inputTokens: metered.inputTokens,
          outputTokens: metered.outputTokens,
          costStatus: hasVerifiedCost ? 'verified' : 'unavailable',
          costUsd: hasVerifiedCost ? (metered.verifiedCostUsd ?? null) : null,
        }
      : {
          status: 'not_measured',
          inputTokens: null,
          outputTokens: null,
          costStatus: 'unavailable',
          costUsd: null,
        },
  }
}
