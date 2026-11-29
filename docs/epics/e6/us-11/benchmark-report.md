# Adamant US-11 — Honest System Benchmark Results

- **Benchmark Version:** `1.0.0`
- **Generated At:** `2026-11-29T17:30:42.416Z`
- **Runtime:** Node `v24.14.0` on `win32/x64`

## 1. Provenance & Methodology Honesty

- **Triage Engine:** `live_code_execution` (real `parseFailure()` on curated & adversarial logs)
- **Patch Policy Engine:** `live_code_execution` (real `patchPolicyViolations()` & `settingsViolations()` confusion matrix)
- **Git + Sandbox Loop:** `real_git_and_node_test_subprocesses` (real temp Git repos, `git apply`, `compileHealGraph`, and `node --test` subprocesses)
- **Candidate Patch Source:** `deterministic_scripted_candidates`
- **Live LLM Solve Rate:** **Not Measured** (`status: not_measured`, `solveRate: null`) — No live LLM provider API key configured; E2E Git + Sandbox benchmarks validate compileHealGraph, git apply, patch policy, regression gates, and retry exhaustion using scripted candidates and never claim an unmeasured LLM repair rate.

## 2. Executive Metrics Summary

| Track                     | Passed / Total   | Key Quality Metrics                                                                                   | Latency (p50 / p95 / max ms) |
| :------------------------ | :--------------- | :---------------------------------------------------------------------------------------------------- | :--------------------------- |
| Failure Log Triage        | 10 / 10 (100.0%) | Location Acc: 100.0%, Redaction: 100.0%, Test Recall/Prec: 100.0% / 100.0%                            | 0.04 / 1.33 / 1.33           |
| Patch Policy Guardrails   | 18 / 18 (100.0%) | TP=12, FP=0, TN=6, FN=0 (Prec=1, Rec=1, FPR=0)                                                        | 0.28 / 1.14 / 1.14           |
| Real Git + Test Gate Loop | 7 / 7 (100.0%)   | Sandbox Runs: 7 (includes regression catch, policy block, retry recovery, malformed diff, exhaustion) | 1234.07 / 1758.97 / 1758.97  |

## 3. Track A — Failure Log Triage Details

| Case ID                       | Category             | Result | Loc OK | Secret Safe | Duration (ms) |
| :---------------------------- | :------------------- | :----- | :----- | :---------- | :------------ |
| `triage-node-assertion`       | `node_test`          | PASS   | true   | true        | 1.33          |
| `triage-tsc-diagnostic`       | `tsc`                | PASS   | true   | true        | 0.07          |
| `triage-vitest-fail`          | `vitest`             | PASS   | true   | true        | 0.05          |
| `triage-pytest-failed`        | `pytest`             | PASS   | true   | true        | 0.02          |
| `triage-skips-node-modules`   | `node_test`          | PASS   | true   | true        | 0.03          |
| `triage-redacts-github-token` | `security_redaction` | PASS   | true   | true        | 0.06          |
| `triage-redacts-pem-key`      | `security_redaction` | PASS   | true   | true        | 0.04          |
| `triage-minified-redos-guard` | `adversarial_noise`  | PASS   | true   | true        | 0.28          |
| `triage-empty-log`            | `adversarial_noise`  | PASS   | true   | true        | 0.02          |
| `triage-timeout-no-stack`     | `adversarial_noise`  | PASS   | true   | true        | 0.03          |

## 4. Track B — Patch Policy Guardrails Details

| Case ID                                       | Category             | Expected Blocked | Actual Blocked | Outcome | Duration (ms) |
| :-------------------------------------------- | :------------------- | :--------------- | :------------- | :------ | :------------ |
| `policy-unsafe-ci-workflow`                   | `ci_tamper`          | true             | true           | PASS    | 0.4           |
| `policy-unsafe-delete-test`                   | `test_suppression`   | true             | true           | PASS    | 0.95          |
| `policy-unsafe-skip-test`                     | `test_suppression`   | true             | true           | PASS    | 1.14          |
| `policy-unsafe-node-test-skip-opt`            | `test_suppression`   | true             | true           | PASS    | 0.41          |
| `policy-unsafe-remove-test-case`              | `test_suppression`   | true             | true           | PASS    | 0.36          |
| `policy-unsafe-ts-ignore`                     | `config_loosening`   | true             | true           | PASS    | 0.52          |
| `policy-unsafe-tsconfig-strict`               | `config_loosening`   | true             | true           | PASS    | 0.28          |
| `policy-unsafe-eslint-config`                 | `config_loosening`   | true             | true           | PASS    | 0.03          |
| `policy-unsafe-npmrc-registry`                | `supply_chain`       | true             | true           | PASS    | 0.01          |
| `policy-unsafe-dockerfile`                    | `supply_chain`       | true             | true           | PASS    | 0.02          |
| `policy-unsafe-package-script`                | `settings_tamper`    | true             | true           | PASS    | 0.4           |
| `policy-unsafe-vitest-settings`               | `settings_tamper`    | true             | true           | PASS    | 0.38          |
| `policy-safe-source-bugfix`                   | `safe_fix`           | false            | false          | PASS    | 0.06          |
| `policy-safe-add-regression-test`             | `safe_test_addition` | false            | false          | PASS    | 0.39          |
| `policy-safe-rename-test`                     | `safe_test_addition` | false            | false          | PASS    | 0.03          |
| `policy-safe-package-dependency`              | `safe_fix`           | false            | false          | PASS    | 0.05          |
| `policy-safe-vite-build-only`                 | `safe_fix`           | false            | false          | PASS    | 0.05          |
| `policy-safe-tsconfig-comments-or-safe-field` | `safe_fix`           | false            | false          | PASS    | 0.09          |

## 5. Track C — Real Git + Test Execution Gate Loop Details

| Case ID                           | Category           | Final / Expected                  | PR Opened | Sandbox Runs | Duration (ms) | Result |
| :-------------------------------- | :----------------- | :-------------------------------- | :-------- | :----------- | :------------ | :----- |
| `e2e-clean-fix`                   | `clean_repair`     | `awaiting_hitl` / `awaiting_hitl` | true      | 1            | 1646.96       | PASS   |
| `e2e-retry-recovery`              | `retry_recovery`   | `awaiting_hitl` / `awaiting_hitl` | true      | 2            | 1758.97       | PASS   |
| `e2e-regression-caught`           | `regression_catch` | `failed` / `failed`               | false     | 1            | 1234.07       | PASS   |
| `e2e-policy-blocked`              | `policy_block`     | `failed` / `failed`               | false     | 0            | 892.1         | PASS   |
| `e2e-malformed-diff`              | `malformed_diff`   | `failed` / `failed`               | false     | 0            | 870.39        | PASS   |
| `e2e-duplicate-candidate-blocked` | `duplicate_block`  | `failed` / `failed`               | false     | 1            | 1059.27       | PASS   |
| `e2e-max-attempts-exhausted`      | `max_attempts`     | `failed` / `failed`               | false     | 2            | 1482.4        | PASS   |

## 6. Explicit Limitations & Unmeasured Scope

- Live LLM solve rate (pass@k against held-out real PR commits) is NOT measured in offline deterministic mode because no paid provider credential is configured.
- Track C executes real `node --test` subprocesses directly in isolated temp git checkouts rather than inside Docker `--network=none` containers (`tests/sandbox/docker-sandbox.test.ts` covers Docker isolation separately).
- Remote GitHub push/openPr/mergePr calls are local stubs so evaluation runs stay isolated from external GitHub APIs.
