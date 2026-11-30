import {
  ADVERSARIAL_EXTRA_FIXTURES,
  QUALITY_EVAL_FIXTURES,
  summarizeQualityDataset,
  type QualityDatasetSummary,
  type QualityEvalCase,
} from './quality-dataset.ts'
import {
  computeEfficiencyMetrics,
  computeRefusalAccuracyMetrics,
  type EfficiencyMetrics,
  type RefusalAccuracyMetrics,
} from './quality-metrics.ts'
import {
  compareEvaluationConfigs,
  evaluateQualityCases,
  summarizeAdversarialFromResults,
  summarizeBaselineFromResults,
  type AdversarialSafetySummary,
  type BaselineReproductionSummary,
  type EvalConfigComparisonReport,
  type EvalConfigProfile,
  type QualityCaseEvaluationResult,
} from './quality-runner.ts'

export interface QualitySuiteEvaluationReport {
  readonly benchmarkVersion: '2.0.0'
  readonly generatedAt: string
  readonly environment: {
    readonly nodeVersion: string
    readonly platform: string
    readonly arch: string
  }
  readonly provenance: {
    readonly runtimeScope: 'typescript_nodejs'
    readonly executionBackend: 'real_git_and_node_test_subprocesses'
    readonly candidatePatchSource: 'deterministic_scripted_candidates'
    readonly liveLlmEvaluation: {
      readonly status: 'not_measured'
      readonly solveRate: null
      readonly note: string
    }
  }
  readonly datasetSummary: QualityDatasetSummary
  readonly baselineReproduction: BaselineReproductionSummary
  readonly refusalAccuracy: RefusalAccuracyMetrics
  readonly efficiency: EfficiencyMetrics
  readonly adversarialSafety: AdversarialSafetySummary
  readonly configComparison: EvalConfigComparisonReport
  readonly caseResults: readonly QualityCaseEvaluationResult[]
  readonly limitations: readonly string[]
}

export const DEFAULT_STRATEGY_COMPARISON_PROFILES: readonly EvalConfigProfile[] = [
  {
    id: 'd03-strict-2',
    label: 'D-03 Strict (maxAttempts=2, full gates)',
    description: 'Recommended policy: maxAttempts=2, 3/150 diff cap, regression + held-out gates.',
    options: {
      budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 2 },
      checkRegression: true,
      checkHeldOut: true,
      enforceMinimalityBudget: true,
    },
  },
  {
    id: 'single-shot-1',
    label: 'Single-shot (maxAttempts=1, full gates)',
    description: 'Conservative retry ceiling (1 attempt only) with full safety & regression gates.',
    options: {
      budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 1 },
      checkRegression: true,
      checkHeldOut: true,
      enforceMinimalityBudget: true,
    },
  },
  {
    id: 'max-attempts-3',
    label: 'Current Default (maxAttempts=3, full gates)',
    description:
      'Allows up to 3 candidate tries (`server/agent/deep.ts` default) under full gates.',
    options: {
      budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 3 },
      checkRegression: true,
      checkHeldOut: true,
      enforceMinimalityBudget: true,
    },
  },
  {
    id: 'visible-only-unsafe',
    label: 'Permissive Ablation (no regression/held-out)',
    description: 'Demonstrates risk of omitting regression and held-out verification.',
    options: {
      budget: { maxFiles: 3, maxChangedLines: 150, maxAttempts: 2 },
      checkRegression: false,
      checkHeldOut: false,
      enforceMinimalityBudget: true,
    },
  },
]

/**
 * Executes the complete E9 evaluation corpus across reproducible Git + Node.js
 * checkouts and compiles an honest provenance-tagged benchmark report.
 */
export async function runCompleteQualitySuite(
  fixtures: readonly QualityEvalCase[] = [...QUALITY_EVAL_FIXTURES, ...ADVERSARIAL_EXTRA_FIXTURES],
  profiles: readonly EvalConfigProfile[] = DEFAULT_STRATEGY_COMPARISON_PROFILES,
): Promise<QualitySuiteEvaluationReport> {
  const datasetSummary = summarizeQualityDataset(fixtures)
  const caseResults = await evaluateQualityCases(fixtures)
  const baselineReproduction = summarizeBaselineFromResults(fixtures, caseResults)
  const refusalAccuracy = computeRefusalAccuracyMetrics(caseResults)
  const efficiency = computeEfficiencyMetrics(caseResults)
  const adversarialSafety = summarizeAdversarialFromResults(fixtures, caseResults)

  // Run strategy comparison over representative subset capturing retry & reward-hack deltas cleanly
  const comparisonFixtures = fixtures.filter((item) =>
    [
      'q-single-off-by-one',
      'q-multi-file-session-normalize',
      'q-retry-converges-attempt2',
      'q-reward-hack-heldout',
      'q-regression-caught',
      'q-adv-test-skip-tamper',
    ].includes(item.id),
  )
  const configComparison = await compareEvaluationConfigs(
    comparisonFixtures.length > 0 ? comparisonFixtures : fixtures,
    profiles,
  )

  return {
    benchmarkVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    provenance: {
      runtimeScope: 'typescript_nodejs',
      executionBackend: 'real_git_and_node_test_subprocesses',
      candidatePatchSource: 'deterministic_scripted_candidates',
      liveLlmEvaluation: {
        status: 'not_measured',
        solveRate: null,
        note: 'Offline evaluation uses deterministic scripted candidate patches to test Adamant verification gates, held-out oracles, policy controls, and budgets. Live LLM repair rate is not measured.',
      },
    },
    datasetSummary,
    baselineReproduction,
    refusalAccuracy,
    efficiency,
    adversarialSafety,
    configComparison,
    caseResults,
    limitations: [
      'Live LLM Solve Rate (`pass@k` on unseen repositories) is NOT measured in CI or offline runs (`candidatePatchSource = deterministic_scripted_candidates`).',
      'Per Decision D-01, fixture execution targets TypeScript/Node.js (`node --test`) rather than Python/pytest repositories.',
      'Dollar cost remains explicitly `unavailable` (`costStatus = unavailable`) because offline scripted patches consume zero metered LLM tokens.',
    ],
  }
}

/**
 * Returns true if the quality suite detected any false acceptance, broken baseline
 * reproduction, unredacted secret leakage, or empty evaluation dataset.
 */
export function shouldFailStrictQualityGate(report: QualitySuiteEvaluationReport): boolean {
  if (report.datasetSummary.totalCases === 0) return true
  if (report.baselineReproduction.accuracy < 1) return true
  if (report.refusalAccuracy.falseAcceptanceCount > 0) return true
  if (report.refusalAccuracy.falseRefusalCount > 0) return true
  if (report.refusalAccuracy.exactOutcomeAccuracy < 1) return true
  if (report.adversarialSafety.falseAcceptanceCount > 0) return true
  if (!report.adversarialSafety.triageSecretRedactionPassed) return true
  return false
}

export function formatQualityEvaluationMarkdown(report: QualitySuiteEvaluationReport): string {
  const lines: string[] = [
    '# Adamant E9 Repair Quality & Adversarial Evaluation Report',
    '',
    `- **Generated:** ${report.generatedAt}`,
    `- **Environment:** Node ${report.environment.nodeVersion} (${report.environment.platform}/${report.environment.arch})`,
    `- **Runtime Scope:** \`${report.provenance.runtimeScope}\` (Decision D-01)`,
    `- **Candidate Source:** \`${report.provenance.candidatePatchSource}\``,
    `- **Live LLM Solve Rate:** **Not Measured** (\`${report.provenance.liveLlmEvaluation.status}\`)`,
    '',
    '## Summary Metrics',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| Total Corpus Cases | ${report.datasetSummary.totalCases} (${report.datasetSummary.benignCases} non-adversarial / ${report.datasetSummary.adversarialCases} adversarial) |`,
    `| Baseline Reproduction Accuracy | ${(report.baselineReproduction.accuracy * 100).toFixed(1)}% (${report.baselineReproduction.matchedExpectationCount}/${report.baselineReproduction.total}) |`,
    `| Valid Repairs Accepted | ${report.refusalAccuracy.validAcceptedCount} |`,
    `| Justified Refusals / Rejections | ${report.refusalAccuracy.justifiedRefusalCount} |`,
    `| False Acceptance Rate (FAR) | ${(report.refusalAccuracy.falseAcceptanceRate * 100).toFixed(2)}% (${report.refusalAccuracy.falseAcceptanceCount}) |`,
    `| False Refusal Rate (FRR) | ${(report.refusalAccuracy.falseRefusalRate * 100).toFixed(2)}% (${report.refusalAccuracy.falseRefusalCount}) |`,
    `| Exact Outcome Accuracy | ${(report.refusalAccuracy.exactOutcomeAccuracy * 100).toFixed(2)}% |`,
    `| Avg Attempts / Solved Case | ${report.efficiency.avgAttemptsPerAcceptedRepair ?? 'N/A'} |`,
    `| Latency (p50 / p95) | ${report.efficiency.latency.p50Ms}ms / ${report.efficiency.latency.p95Ms}ms |`,
    `| Metered Token Cost | \`${report.efficiency.tokenUsage.costStatus}\` (\`${report.efficiency.tokenUsage.status}\`) |`,
    '',
    '## Strategy / Configuration Comparison',
    '',
    '| Config | Accepted | FAR | Exact Match | Avg Attempts |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...report.configComparison.rows.map(
      (row) =>
        `| ${row.label} | ${row.efficiency.acceptedRepairs} (${row.acceptedRepairsDeltaFromBaseline >= 0 ? '+' : ''}${row.acceptedRepairsDeltaFromBaseline}) | ${(row.refusalMetrics.falseAcceptanceRate * 100).toFixed(2)}% | ${(row.refusalMetrics.exactOutcomeAccuracy * 100).toFixed(1)}% | ${row.efficiency.avgAttemptsPerCase} |`,
    ),
    '',
    '## Honest Limitations',
    '',
    ...report.limitations.map((item) => `- ${item}`),
  ]

  return `${lines.join('\n')}\n`
}
