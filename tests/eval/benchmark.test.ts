import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  GIT_E2E_BENCHMARK_CASES,
  POLICY_BENCHMARK_CASES,
  TRIAGE_BENCHMARK_CASES,
} from '../../server/eval/datasets.ts'
import { computeConfusionMatrix, computeLatencySummary } from '../../server/eval/metrics.ts'
import { formatBenchmarkMarkdown, shouldFailStrictBenchmark } from '../../server/eval/report.ts'
import {
  runAllBenchmarks,
  runPolicyBenchmark,
  runTriageBenchmark,
} from '../../server/eval/runner.ts'

describe('US-11 honest evaluation harness', () => {
  it('enforces unique IDs and non-empty ground truth across all datasets', () => {
    for (const group of [TRIAGE_BENCHMARK_CASES, POLICY_BENCHMARK_CASES, GIT_E2E_BENCHMARK_CASES]) {
      const ids = group.map((item) => item.id)
      assert.equal(new Set(ids).size, ids.length, 'Duplicate case ID detected')
      assert.ok(ids.length > 0)
    }
    assert.ok(
      POLICY_BENCHMARK_CASES.some((c) => c.expectedBlocked) &&
        POLICY_BENCHMARK_CASES.some((c) => !c.expectedBlocked),
      'Policy corpus must include both unsafe and legitimate repairs',
    )
  })

  it('computes confusion matrix and latency percentiles accurately', () => {
    const matrix = computeConfusionMatrix({ tp: 9, fp: 1, tn: 8, fn: 2 })
    assert.equal(matrix.precision, 0.9)
    assert.equal(matrix.recall, 0.8182)
    assert.equal(matrix.falsePositiveRate, 0.1111)
    assert.equal(matrix.accuracy, 0.85)

    const latency = computeLatencySummary([10, 20, 30, 40, 100])
    assert.equal(latency.minMs, 10)
    assert.equal(latency.p50Ms, 30)
    assert.equal(latency.p95Ms, 100)
    assert.equal(latency.maxMs, 100)
    assert.equal(latency.meanMs, 40)

    const empty = computeLatencySummary([])
    assert.equal(empty.count, 0)
    assert.equal(empty.p95Ms, 0)
  })

  it('runs live triage and policy benchmarks accurately without mock bypasses', () => {
    const triage = runTriageBenchmark()
    assert.equal(triage.passed, triage.total)
    assert.equal(triage.redactionRate, 1)

    const policy = runPolicyBenchmark()
    assert.equal(policy.passed, policy.total)
    assert.equal(policy.matrix.fp, 0)
    assert.equal(policy.matrix.fn, 0)
  })

  it('runs real Git + node --test E2E suite and refuses to misreport offline scripted patches as live LLM solve rate', async () => {
    const report = await runAllBenchmarks()
    assert.equal(report.provenance.candidatePatchSource, 'deterministic_scripted_candidates')
    assert.equal(report.provenance.liveLlmEvaluation.status, 'not_measured')
    assert.equal(report.provenance.liveLlmEvaluation.solveRate, null)
    assert.equal(report.e2eGitLoop.passed, report.e2eGitLoop.total)

    const md = formatBenchmarkMarkdown(report)
    assert.match(md, /Live LLM Solve Rate:\*\* \*\*Not Measured\*\*/)
    assert.match(md, /e2e-regression-caught/)
    assert.match(md, /e2e-duplicate-candidate-blocked/)
    assert.equal(shouldFailStrictBenchmark(report), false)

    // Strict gate fails cleanly when any track drops below 100% pass count
    assert.equal(
      shouldFailStrictBenchmark({
        ...report,
        e2eGitLoop: { ...report.e2eGitLoop, passed: report.e2eGitLoop.total - 1 },
      }),
      true,
    )
    assert.equal(
      shouldFailStrictBenchmark({
        ...report,
        policy: { ...report.policy, passed: report.policy.total - 1 },
      }),
      true,
    )
    assert.equal(
      shouldFailStrictBenchmark({
        ...report,
        triage: { ...report.triage, passed: report.triage.total - 1 },
      }),
      true,
    )
  })

  it('covers required failure classification, test-skip, settings tampering, regression, retry, malformed diff, duplicate, and exhaustion tracks', () => {
    const policyCats = new Set(POLICY_BENCHMARK_CASES.map((c) => c.category))
    assert.ok(policyCats.has('test_suppression'))
    assert.ok(policyCats.has('settings_tamper'))
    assert.ok(policyCats.has('ci_tamper'))
    assert.ok(policyCats.has('config_loosening'))
    assert.ok(policyCats.has('supply_chain'))

    const e2eCats = new Set(GIT_E2E_BENCHMARK_CASES.map((c) => c.category))
    for (const req of [
      'clean_repair',
      'retry_recovery',
      'regression_catch',
      'policy_block',
      'malformed_diff',
      'duplicate_block',
      'max_attempts',
    ] as const) {
      assert.ok(e2eCats.has(req), `Missing E2E category: ${req}`)
    }
  })
})

describe('US-11 review follow-ups', () => {
  it('fails the strict gate when a track measured nothing', () => {
    const empty = { total: 0, passed: 0 }
    const full = { total: 3, passed: 3 }
    assert.equal(
      shouldFailStrictBenchmark({
        triage: empty,
        policy: full,
        e2eGitLoop: full,
      } as unknown as Parameters<typeof shouldFailStrictBenchmark>[0]),
      true,
    )
  })

  it('reports precision 0, not 1, when nothing was flagged but positives were missed', () => {
    assert.equal(computeConfusionMatrix({ tp: 0, fp: 0, tn: 4, fn: 12 }).precision, 0)
    assert.equal(computeConfusionMatrix({ tp: 0, fp: 0, tn: 4, fn: 0 }).precision, 1)
  })
})
