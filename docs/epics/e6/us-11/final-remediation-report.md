# Adamant US-11 — Final Remediation Report

**Milestone:** US-11 Honest System Benchmark & Evaluation  
**Gate Date:** 2026-11-29  
**Verdict:** **APPROVED**

---

## 1. Remediations Completed

| Finding ID                | Summary                                                                                                                                                                                                               | Files Changed                                                                         | Verification Result                                                                                                           |
| :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------- |
| **E6-AUD-04 (US-11)**     | Wired `tests/eval/*.test.ts` into root `package.json` `"test"` script so both `pnpm test` and GitHub Actions CI (`ci.yaml` step `Test`) automatically execute US-11 evaluation tests without duplicate globs          | `package.json`                                                                        | **PASS** (`tests/eval/benchmark.test.ts` verified inside `pnpm test`: `2751` total, `2744` passed, `0` failed, `7` env skips) |
| **US-11 Strict CLI Gate** | Extracted reusable `shouldFailStrictBenchmark(report)` helper shared by `scripts/benchmark-eval.mjs` and verified negative/failure gating paths and required dataset track coverage in `tests/eval/benchmark.test.ts` | `server/eval/report.ts`, `scripts/benchmark-eval.mjs`, `tests/eval/benchmark.test.ts` | **PASS** (`5/5` in `benchmark.test.ts`; `--strict` CLI exited `0` with `Triage 10/10, Policy 18/18, E2E Git Loop 7/7`)        |

---

## 2. Provenance & Honesty Verification

- **Triage & Policy Tracks:** `live_code_execution` (`parseFailure`, `patchPolicyViolations`, `settingsViolations`).
- **E2E Git + Test Loop Track:** `real_git_and_node_test_subprocesses` with `deterministic_scripted_candidates`.
- **Live LLM Evaluation:** Explicitly preserved as `status: "not_measured"`, `solveRate: null`. No fabricated `pass@k`, model performance, or USD cost claims exist anywhere in reports or outputs.
- **Checks Executed After Final US-11 Edits:**
  - `node --experimental-strip-types scripts/benchmark-eval.mjs --strict`: **PASS** (`exit 0`, `10/10`, `18/18`, `7/7`)
  - `node --experimental-strip-types --test tests/eval/benchmark.test.ts`: **PASS** (`5/5`, `exit 0`)
  - `pnpm test`: **PASS** (`2,744` passed, `0` failed, `7` Win32/Docker skips + `7` Postgres suites skipped via `ADAMANT_TEST_DATABASE_URL` unset)
  - `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`: **PASS** (`exit 0`)
