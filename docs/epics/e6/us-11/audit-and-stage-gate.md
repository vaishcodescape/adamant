# Adamant US-11 — Adversarial Audit & Stage-Gate Report

**Milestone:** EPIC E6 / US-11 (_Measure the System Honestly_)  
**Date:** 2026-11-29  
**Verdict:** **CONDITIONALLY APPROVED TO PROCEED TO US-12 (OFFLINE DETERMINISTIC BENCHMARK MODE)**

---

## 1. Independent Adversarial Audit Findings & Remediations

During construction and pre-gate review of `server/eval/`, three genuine issues surfaced and were remediated:

| Finding     | Severity | Discovery Signal                                                                       | Root Cause & Remediation                                                                                                                                                                                                                            |
| :---------- | :------- | :------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `F-US11-01` | High     | `e2e-regression-caught` failed in initial benchmark run (`sandboxRuns=0`)              | Invalid diff hunk header (`@@ -1,5 +1,8 @@` vs 6-line file) failed real `git apply`. Fixed hunk (`@@ -1,6 +1,6 @@`) so `git apply` succeeds and the real `node --test` focus+full suite catches the `mul()` regression during sandbox validation.   |
| `F-US11-02` | Medium   | `e2e-max-attempts-exhausted` stopped at `sandboxRuns=1`                                | `patchNode` enforces full-history duplicate hash rejection (`candidateHashes`). Separated into two cases: `e2e-duplicate-candidate-blocked` (`1` sandbox run) and `e2e-max-attempts-exhausted` (`2` distinct failing candidates, `2` sandbox runs). |
| `F-US11-03` | High     | `tests/eval/benchmark.test.ts` initially reported `sandboxRuns=0` inside `node --test` | Child `node --test` subprocesses inherited `NODE_TEST_CONTEXT` from the parent test runner. Stripped `NODE_TEST_CONTEXT` from `runNodeTestsInRepo` child `env` and wrapped `createTempGitRepo` in leak-safe cleanup on failure.                     |

---

## 2. Anti-Inflation & Provenance Verification

- **No simulated verdicts:** `runTriageBenchmark` executes real `parseFailure()`, `runPolicyBenchmark` executes real `patchPolicyViolations()` & `settingsViolations()`, and `runGitE2EBenchmark` initializes real Git repositories on disk, confirms failing baseline tests BEFORE repair, applies diffs via real `git apply`, and validates via real `node --test` subprocesses inside `compileHealGraph`.
- **No fabricated AI metrics:** `provenance.liveLlmEvaluation` explicitly reports `status: 'not_measured'` and `solveRate: null` when no live LLM key is configured.
- **Balanced confusion matrix:** Policy evaluation covers both adversarial bypasses (`TP = 12`, `FN = 0`) and legitimate source/test/dependency edits (`TN = 6`, `FP = 0`, `FPR = 0`).

---

## 3. Verified Post-Final-Edit Checks

- `node --experimental-strip-types scripts/benchmark-eval.mjs --strict`: **Triage 10/10, Policy 18/18, E2E Git Loop 7/7** (exit 0).
- `pnpm format:check`: **PASS** (exit 0)
- `pnpm typecheck`: **PASS** across all 5 workspace packages + tests (exit 0)
- `pnpm lint`: **PASS** (`eslint .`, 0 errors)
- `node --experimental-strip-types --test tests/eval/benchmark.test.ts tests/heal-timings.test.ts`: **8 passed, 0 failed, 0 skipped across 4 suites** (exit 0)

**Explicit Scope Limitation:** Live model pass@k (`OPENAI_API_KEY` / live CLI inference) and Docker container isolation inside Track C remain external to offline execution; Docker isolation is tested separately in `tests/sandbox/docker-sandbox.test.ts`.

**Stage-Gate Decision:** **APPROVED TO PROCEED TO US-12**
