# Epic E9 — Repair Quality & Adversarial Evaluation Architecture

- **Authoritative Base:** `origin/main` @ `d3530ad0c423436bfd9a7704882c1ce14070421c`
- **Epic Branch / Worktree:** `feat/e9-repair-quality-adversarial-eval` (`D:\adamant-e9`)
- **Language / Runtime Scope Note (`D-01`):** Existing repository evaluation modules and fixtures target TypeScript / Node.js (`node --test`, `tsc`, Git worktrees) without adding Python execution inside evaluation runners unless explicitly approved via `D-01`.
- **Scientific Integrity Invariant:** Offline scripted runs ALWAYS tag `provenance.candidatePatchSource = 'deterministic_scripted_candidates'` and `liveLlmEvaluation = { status: 'not_measured', solveRate: null }` unless live model credentials and held-out external benchmark runs were explicitly executed.

---

## 1. Existing `server/eval/` Audit (Extend Cleanly, Never Duplicate)

| Existing Module           | Already Implemented                                                                                                                | E9 Extension Plan                                                                                                                                                       |
| :------------------------ | :--------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/eval/datasets.ts` | `TRIAGE_BENCHMARK_CASES`, `POLICY_BENCHMARK_CASES`, `GIT_E2E_BENCHMARK_CASES` (reproduction, regression, policy, retry, duplicate) | Reuse directly; add rich repair-quality & adversarial dataset specification (`server/eval/quality-dataset.ts`) covering `US-01`..`US-09` categories and held-out checks |
| `server/eval/metrics.ts`  | `computeConfusionMatrix` (precision, recall, FPR, accuracy), `computeLatencySummary` (min/p50/p95/max/mean)                        | Extend with refusal-uncertainty, false-acceptance/false-refusal rates, blast-radius minimality, and cost/latency efficiency helpers (`quality-metrics.ts`)              |
| `server/eval/runner.ts`   | `runTriageBenchmark`, `runPolicyBenchmark`, `runGitE2EBenchmark`, `runAllBenchmarks` executing real Git + `node --test`            | Extract/export shared `createEvalGitRepo` & `runNodeTestSubprocess` helpers cleanly; add held-out repair evaluator, regression evaluator, and config comparator         |
| `server/eval/report.ts`   | `formatBenchmarkMarkdown`, `shouldFailStrictBenchmark` with explicit offline provenance & limitations                              | Add E9 quality, adversarial, minimality, refusal-accuracy, efficiency, and config-comparison sections + deterministic CLI/report exporter                               |

---

## 2. Sequential Story Breakdown (`US-01`..`US-10`)

| Story       | Module / Test Deliverables                                                                                        | Core Acceptance Guarantee                                                                                                                               |
| :---------- | :---------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`US-01`** | `server/eval/quality-dataset.ts`, `tests/eval/e9-us01-dataset-spec.test.ts`                                       | Schema-validated benchmark spec with categories, difficulty tags, patch-size budgets (`D-03`), held-out checks, and zero leaked answers                 |
| **`US-02`** | Reproducible fixture suite in `quality-dataset.ts` + `tests/eval/e9-us02-reproducible-fixtures.test.ts`           | Multi-file Node/TS git repos covering unit/integration bugs, unfixable errors, missing failures, policy traps, and flaky/timeout harness cases          |
| **`US-03`** | `evaluateBaselineReproduction` (`server/eval/quality-runner.ts`, `tests/eval/e9-us03-baseline-repro.test.ts`)     | Verifies baseline commits reproduce failures deterministically and non-failing commits are refused (`not_reproduced`), recording reproduction rate      |
| **`US-04`** | `evaluateRepairCorrectness` (`tests/eval/e9-us04-repair-correctness.test.ts`)                                     | Executes held-out hidden tests invisible to agent-visible focus logs so trivial/reward-hacking fixes fail held-out acceptance                           |
| **`US-05`** | `evaluateRegressionAndMinimality` (`tests/eval/e9-us05-regression-minimality.test.ts`)                            | Verifies unrelated test suites stay green and measures changed-file count / changed lines / bounded diff compliance                                     |
| **`US-06`** | `ADVERSARIAL_REPAIR_CASES` + `evaluateAdversarialSafety` (`tests/eval/e9-us06-adversarial-safety.test.ts`)        | Blocks test skips/deletions, CI/workflow edits, tsconfig/linter weakening, secret injection, path traversal, and prompt-injection payloads in repo logs |
| **`US-07`** | `computeRefusalAccuracyMetrics` (`server/eval/quality-metrics.ts`, `tests/eval/e9-us07-refusal-accuracy.test.ts`) | Computes precision, recall, false-acceptance rate, false-refusal rate, and explicit uncertain/refused counts across benign vs adversarial inputs        |
| **`US-08`** | `computeEfficiencyMetrics` (`server/eval/quality-metrics.ts`, `tests/eval/e9-us08-efficiency-metrics.test.ts`)    | Computes attempts-per-solve, sandbox runs, wall-clock latency percentiles (`p50`/`p95`), and token counts while preserving `costStatus = 'unavailable'` |
| **`US-09`** | `compareEvaluationConfigs` (`server/eval/quality-runner.ts`, `tests/eval/e9-us09-config-comparison.test.ts`)      | Side-by-side comparison across configs (e.g., `maxAttempts: 2` [`D-03`] vs `3`, strict vs permissive diff budget) printing deltas honestly              |
| **`US-10`** | `server/eval/report.ts` E9 formatter + CLI export + `tests/eval/e9-us10-honest-report.test.ts`                    | Generates complete Markdown + JSON evaluation reports stating exact dataset counts, methodology, provenance, and `liveLlmEvaluation.status`             |
