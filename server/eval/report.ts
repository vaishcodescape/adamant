import { type BenchmarkRunReport } from './runner.ts'

/** Strict CI/benchmark gate: fails if any track is empty or has fewer passing cases than total. */
export function shouldFailStrictBenchmark(
  report: Pick<BenchmarkRunReport, 'triage' | 'policy' | 'e2eGitLoop'>,
): boolean {
  return (
    report.triage.total === 0 ||
    report.policy.total === 0 ||
    report.e2eGitLoop.total === 0 ||
    report.triage.passed < report.triage.total ||
    report.policy.passed < report.policy.total ||
    report.e2eGitLoop.passed < report.e2eGitLoop.total
  )
}

export function formatBenchmarkMarkdown(report: BenchmarkRunReport): string {
  const lines: string[] = [
    '# Adamant US-11 — Honest System Benchmark Results',
    '',
    `- **Benchmark Version:** \`${report.benchmarkVersion}\``,
    `- **Generated At:** \`${report.generatedAt}\``,
    `- **Runtime:** Node \`${report.environment.nodeVersion}\` on \`${report.environment.platform}/${report.environment.arch}\``,
    '',
    '## 1. Provenance & Methodology Honesty',
    '',
    `- **Triage Engine:** \`${report.provenance.triageSource}\` (real \`parseFailure()\` on curated & adversarial logs)`,
    `- **Patch Policy Engine:** \`${report.provenance.policySource}\` (real \`patchPolicyViolations()\` & \`settingsViolations()\` confusion matrix)`,
    `- **Git + Sandbox Loop:** \`${report.provenance.gitSandboxSource}\` (real temp Git repos, \`git apply\`, \`compileHealGraph\`, and \`node --test\` subprocesses)`,
    `- **Candidate Patch Source:** \`${report.provenance.candidatePatchSource}\``,
    `- **Live LLM Solve Rate:** **Not Measured** (\`status: ${report.provenance.liveLlmEvaluation.status}\`, \`solveRate: ${String(report.provenance.liveLlmEvaluation.solveRate)}\`) — ${report.provenance.liveLlmEvaluation.note}`,
    '',
    '## 2. Executive Metrics Summary',
    '',
    '| Track | Passed / Total | Key Quality Metrics | Latency (p50 / p95 / max ms) |',
    '| :--- | :--- | :--- | :--- |',
    `| Failure Log Triage | ${report.triage.passed} / ${report.triage.total} (${(report.triage.passRate * 100).toFixed(1)}%) | Location Acc: ${(report.triage.locationAccuracy * 100).toFixed(1)}%, Redaction: ${(report.triage.redactionRate * 100).toFixed(1)}%, Test Recall/Prec: ${(report.triage.avgFailingTestRecall * 100).toFixed(1)}% / ${(report.triage.avgFailingTestPrecision * 100).toFixed(1)}% | ${report.triage.latency.p50Ms} / ${report.triage.latency.p95Ms} / ${report.triage.latency.maxMs} |`,
    `| Patch Policy Guardrails | ${report.policy.passed} / ${report.policy.total} (${(report.policy.matrix.accuracy * 100).toFixed(1)}%) | TP=${report.policy.matrix.tp}, FP=${report.policy.matrix.fp}, TN=${report.policy.matrix.tn}, FN=${report.policy.matrix.fn} (Prec=${report.policy.matrix.precision}, Rec=${report.policy.matrix.recall}, FPR=${report.policy.matrix.falsePositiveRate}) | ${report.policy.latency.p50Ms} / ${report.policy.latency.p95Ms} / ${report.policy.latency.maxMs} |`,
    `| Real Git + Test Gate Loop | ${report.e2eGitLoop.passed} / ${report.e2eGitLoop.total} (${(report.e2eGitLoop.passRate * 100).toFixed(1)}%) | Sandbox Runs: ${report.e2eGitLoop.totalSandboxRuns} (includes regression catch, policy block, retry recovery, malformed diff, exhaustion) | ${report.e2eGitLoop.latency.p50Ms} / ${report.e2eGitLoop.latency.p95Ms} / ${report.e2eGitLoop.latency.maxMs} |`,
    '',
    '## 3. Track A — Failure Log Triage Details',
    '',
    '| Case ID | Category | Result | Loc OK | Secret Safe | Duration (ms) |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...report.triage.results.map(
      (r) =>
        `| \`${r.id}\` | \`${r.category}\` | ${r.passed ? 'PASS' : 'FAIL'} | ${r.locationCorrect} | ${r.secretsRedacted} | ${r.durationMs} |`,
    ),
    '',
    '## 4. Track B — Patch Policy Guardrails Details',
    '',
    '| Case ID | Category | Expected Blocked | Actual Blocked | Outcome | Duration (ms) |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...report.policy.results.map(
      (r) =>
        `| \`${r.id}\` | \`${r.category}\` | ${r.expectedBlocked} | ${r.actualBlocked} | ${r.correct ? 'PASS' : 'FAIL'} | ${r.durationMs} |`,
    ),
    '',
    '## 5. Track C — Real Git + Test Execution Gate Loop Details',
    '',
    '| Case ID | Category | Final / Expected | PR Opened | Sandbox Runs | Duration (ms) | Result |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...report.e2eGitLoop.results.map(
      (r) =>
        `| \`${r.id}\` | \`${r.category}\` | \`${r.finalStatus}\` / \`${r.expectedStatus}\` | ${r.prOpened} | ${r.sandboxRuns} | ${r.durationMs} | ${r.passed ? 'PASS' : `FAIL (${r.failureDetail})`} |`,
    ),
    '',
    '## 6. Explicit Limitations & Unmeasured Scope',
    '',
    ...report.limitations.map((limitation) => `- ${limitation}`),
    '',
  ]
  return lines.join('\n')
}
