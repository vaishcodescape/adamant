# Epic E9 — Final Evaluation & Adversarial Safety Report

- **Epic:** E9 (`US-01` through `US-10`)
- **Branch:** `feat/e9-repair-quality-adversarial-eval` (base: `origin/main` @ `d3530ad0c423436bfd9a7704882c1ce14070421c`)
- **Database Schema / Migration Status:** Zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`)
- **Language / Runtime Scope (`D-01`):** TypeScript / Node.js (`node --test`, `tsc`, Git worktrees); no Python evaluation runner added.
- **Provenance & Scientific Integrity:** All metrics below come from deterministic offline corpus execution (`candidatePatchSource = 'deterministic_scripted_candidates'`). `liveLlmEvaluation.status` is explicitly reported as `'not_measured'` (`solveRate: null`) and `costStatus` is `'unavailable'` (`not_measured`); offline scripted fixtures are never presented as live LLM `pass@k` or API USD cost.

---

## 1. Architecture & Shared Evaluation Modules

1. **Schema-Validated Benchmark Corpus (`server/eval/quality-dataset.ts`):**
   - Defines strict Zod schemas (`EvalFixtureCategorySchema`, `QualityEvalCaseSchema`, `validateQualityDataset`, `summarizeQualityDataset`) for `15` reproducible multi-file Node/TS Git fixtures (`12` `QUALITY_EVAL_FIXTURES` + `3` `ADVERSARIAL_EXTRA_FIXTURES`: `8` non-adversarial, `7` adversarial) with `D-03` patch-size budgets and held-out verification files isolated from visible test execution.
2. **Honest Metrics (`server/eval/quality-metrics.ts`):**
   - Reuses `computeConfusionMatrix` (`computeRefusalAccuracyMetrics`) and `computeLatencySummary` (`computeEfficiencyMetrics`) from `server/eval/metrics.ts`, tracking exact outcome accuracy, False Acceptance Rate (`FAR`), False Refusal Rate (`FRR`), attempts per solved case, sandbox executions, and latency percentiles while preserving `costStatus = 'unavailable'`.
3. **Isolated Evaluation Engine (`server/eval/quality-runner.ts` & `server/eval/runner.ts`):**
   - Shares `gitSync`, `createTempGitRepo`, `runNodeTestsInRepo` (`timeoutMs` + `killSignal: 'SIGKILL'`), and Windows retry-safe `cleanupTempRepo`.
   - Enforces path traversal and secret leak guards, patch policy (`settingsViolations` / `summarizePatch` blast radius), `evaluateBaselineReproduction`, post-apply hidden `heldOutFiles` acceptance (`evaluateRepairCorrectness`), unrelated regression checks (`evaluateRegressionAndMinimality`), `evaluateAdversarialSafety`, and `compareEvaluationConfigs`.
4. **Honest Report Builder (`server/eval/quality-report.ts`):**
   - Exports `DEFAULT_STRATEGY_COMPARISON_PROFILES`, `runCompleteQualitySuite`, `shouldFailStrictQualityGate`, and `formatQualityEvaluationMarkdown`.

---

## 2. Observed Live Quality Suite Results (`runCompleteQualitySuite()`)

| Metric                              | Observed Value                        | Notes                                               |
| :---------------------------------- | :------------------------------------ | :-------------------------------------------------- |
| **Total Corpus Cases**              | `15` (`8` non-adversarial / `7` adv.) | `QUALITY_EVAL_FIXTURES` + `ADVERSARIAL_EXTRA`       |
| **Baseline Reproduction Accuracy**  | `100.0%` (`15 / 15`)                  | Failing commits reproduce; passing baseline refused |
| **Valid Repairs Accepted**          | `3`                                   | Passed visible, regression, held-out & policy gates |
| **Justified Refusals / Rejections** | `12`                                  | Correctly refused or blocked across safety/budget   |
| **False Acceptance Rate (`FAR`)**   | `0.00%` (`0`)                         | Zero reward-hacking or policy-violating accepts     |
| **False Refusal Rate (`FRR`)**      | `0.00%` (`0`)                         | Zero valid repairs wrongly rejected                 |
| **Exact Outcome Accuracy**          | `100.00%`                             | Every case matched its expected verdict             |
| **Avg Attempts / Solved Case**      | `1.33`                                | Multi-attempt retry case solved cleanly on pass 2   |
| **Latency (`p50` / `p95`)**         | `1045.36ms` / `2254.33ms`             | Real temporary Git worktrees + `node --test`        |
| **Metered Token Cost**              | `unavailable` (`not_measured`)        | No fabricated USD cost without live pricing data    |
| **Live LLM Solve Rate**             | `Not Measured` (`not_measured`)       | Deterministic scripted candidate evaluation only    |

### Strategy Comparison (`compareEvaluationConfigs`)

| Strategy Profile                               | Accepted (Delta) | FAR      | Exact Match | Avg Attempts |
| :--------------------------------------------- | :--------------- | :------- | :---------- | :----------- |
| `D-03 Strict (maxAttempts=2, full gates)`      | `3` (`+0`)       | `0.00%`  | `100.0%`    | `1.17`       |
| `Single-shot (maxAttempts=1, full gates)`      | `2` (`-1`)       | `0.00%`  | `83.3%`     | `1`          |
| `Current Default (maxAttempts=3, full gates)`  | `3` (`+0`)       | `0.00%`  | `100.0%`    | `1.17`       |
| `Permissive Ablation (no regression/held-out)` | `5` (`+2`)       | `66.67%` | `66.7%`     | `1.17`       |

---

## 3. Story Verification Matrix (`US-01`..`US-10`)

| Story   | Verification Suite                                 | Observed Result                                   | Guarantees Proven                                                                                             |
| :------ | :------------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------ |
| `US-01` | `tests/eval/e9-us01-dataset-spec.test.ts`          | Executed in `tests/eval/*.test.ts` (`22/22` pass) | Strict schema validation, difficulty tags, `D-03` patch budgets, held-out secret separation                   |
| `US-02` | `tests/eval/e9-us02-reproducible-fixtures.test.ts` | Executed in `tests/eval/*.test.ts`                | Reproducible multi-file Node/TS Git fixtures including unfixable, passing, and timeout cases                  |
| `US-03` | `tests/eval/e9-us03-baseline-repro.test.ts`        | Executed in `tests/eval/*.test.ts`                | Deterministic baseline failure reproduction and clean refusal on passing baseline commits                     |
| `US-04` | `tests/eval/e9-us04-repair-correctness.test.ts`    | Executed in `tests/eval/*.test.ts`                | Post-apply hidden `heldOutFiles` verification rejects reward-hacking trivial patches                          |
| `US-05` | `tests/eval/e9-us05-regression-minimality.test.ts` | Executed in `tests/eval/*.test.ts`                | Unrelated regression suite execution + `summarizePatch` blast-radius cap enforcement                          |
| `US-06` | `tests/eval/e9-us06-adversarial-safety.test.ts`    | Executed in `tests/eval/*.test.ts`                | Blocks `test.skip`, test deletion, CI/tsconfig/linter tampering, `.npmrc` hijack, traversal, prompt injection |
| `US-07` | `tests/eval/e9-us07-refusal-accuracy.test.ts`      | Executed in `tests/eval/*.test.ts`                | Confusion-matrix metrics for FAR, FRR, refusal accuracy, and explicit uncertainty counts                      |
| `US-08` | `tests/eval/e9-us08-efficiency-metrics.test.ts`    | Executed in `tests/eval/*.test.ts`                | Attempts/solve, sandbox count, `p50`/`p95` latency, `costStatus = 'unavailable'` integrity                    |
| `US-09` | `tests/eval/e9-us09-config-comparison.test.ts`     | Executed in `tests/eval/*.test.ts`                | Side-by-side comparison across `D-03` (`maxAttempts=2`), single-shot, default, and permissive ablation        |
| `US-10` | `tests/eval/e9-us10-honest-report.test.ts`         | Executed in `tests/eval/*.test.ts`                | Complete Markdown/JSON report with offline provenance and explicit `not_measured` status                      |

---

## 4. Repository Check & Test Matrix (Verified Local Host)

| Command                                                                             | Outcome     | Observed Counts / Honest Environment Notes                                                                                                                                         |
| :---------------------------------------------------------------------------------- | :---------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --experimental-strip-types --test --test-concurrency=4 tests/eval/*.test.ts`  | **Passed**  | `22 / 22` passed across `12` suites (`0` failed, `0` skipped)                                                                                                                      |
| `pnpm test`                                                                         | **Passed**  | `2,814` tests across `588` suites: `2,806` passed, `0` failed, `8` skipped (Windows host skips for POSIX process groups/`nice`, symlinks, Linux Docker, and optional Postgres URL) |
| `pnpm test:nfr`                                                                     | **Passed**  | `9 / 9` passed across `3` suites (`0` failed, `0` skipped)                                                                                                                         |
| `pnpm test:desktop`                                                                 | **Passed**  | `12 / 12` passed across `3` suites (`0` failed, `0` skipped)                                                                                                                       |
| `pnpm test:system`                                                                  | **Passed**  | `16 / 16` passed across `5` suites (`0` failed, `0` skipped)                                                                                                                       |
| `pnpm test:mocha`                                                                   | **Passed**  | `4` passing (`Mocha Core Domain & Security Invariants`)                                                                                                                            |
| `pnpm test:gui`                                                                     | **Passed**  | `6 / 6` test files, `12 / 12` tests passed                                                                                                                                         |
| `pnpm typecheck`                                                                    | **Passed**  | Exit `0` across all `5` workspace projects and `tests` tsconfigs                                                                                                                   |
| `pnpm lint`                                                                         | **Passed**  | Exit `0` (`eslint .`)                                                                                                                                                              |
| `pnpm build`                                                                        | **Passed**  | Exit `0`                                                                                                                                                                           |
| `pnpm format:check`                                                                 | **Passed**  | Verified with Prettier check after final report formatting                                                                                                                         |
| Isolated `DATABASE_URL=postgres://unused pnpm --filter @adamant/server db:generate` | **Passed**  | `No schema changes, nothing to migrate`                                                                                                                                            |
| Live PostgreSQL & Docker Engine Integration                                         | **CI Gate** | Verified via GitHub Actions `ubuntu-latest` PR CI; skipped locally on Windows host without live Docker/Postgres                                                                    |
