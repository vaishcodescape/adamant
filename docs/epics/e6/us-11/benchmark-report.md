# Adamant US-11 — Honest System Benchmark Results

- **Benchmark Version:** `1.0.0`
- **Generated At:** `2026-11-30T07:24:34.352Z`
- **Runtime:** Node `v26.13.1` on `darwin/arm64`

## 1. Provenance & Methodology Honesty

- **Triage Engine:** `live_code_execution` (real `parseFailure()` on curated & adversarial logs)
- **Patch Policy Engine:** `live_code_execution` (real `patchPolicyViolations()` & `settingsViolations()` confusion matrix)
- **Git + Sandbox Loop:** `real_git_and_node_test_subprocesses` (real temp Git repos, `git apply`, `compileHealGraph`, and `node --test` subprocesses)
- **Candidate Patch Source:** `deterministic_scripted_candidates`
- **Live LLM Solve Rate:** **Not Measured** (`status: not_measured`, `solveRate: null`) — This harness has no live-LLM mode; E2E Git + Sandbox benchmarks validate compileHealGraph, git apply, patch policy, regression gates, and retry exhaustion using scripted candidates and never claim an unmeasured LLM repair rate.

## 2. Executive Metrics Summary

| Track                     | Passed / Total   | Key Quality Metrics                                                                                   | Latency (p50 / p95 / max ms) |
| :------------------------ | :--------------- | :---------------------------------------------------------------------------------------------------- | :--------------------------- |
| Failure Log Triage        | 10 / 10 (100.0%) | Location Acc: 100.0%, Redaction: 100.0%, Test Recall/Prec: 100.0% / 100.0%                            | 0.02 / 0.76 / 0.76           |
| Patch Policy Guardrails   | 18 / 18 (100.0%) | TP=12, FP=0, TN=6, FN=0 (Prec=1, Rec=1, FPR=0)                                                        | 0.08 / 0.61 / 0.61           |
| Real Git + Test Gate Loop | 7 / 7 (100.0%)   | Sandbox Runs: 7 (includes regression catch, policy block, retry recovery, malformed diff, exhaustion) | 591.03 / 816.97 / 816.97     |

## 3. Track A — Failure Log Triage Details

| Case ID                       | Category             | Result | Loc OK | Secret Safe | Duration (ms) |
| :---------------------------- | :------------------- | :----- | :----- | :---------- | :------------ |
| `triage-node-assertion`       | `node_test`          | PASS   | true   | true        | 0.76          |
| `triage-tsc-diagnostic`       | `tsc`                | PASS   | true   | true        | 0.02          |
| `triage-vitest-fail`          | `vitest`             | PASS   | true   | true        | 0.02          |
| `triage-pytest-failed`        | `pytest`             | PASS   | true   | true        | 0.02          |
| `triage-skips-node-modules`   | `node_test`          | PASS   | true   | true        | 0.01          |
| `triage-redacts-github-token` | `security_redaction` | PASS   | true   | true        | 0.03          |
| `triage-redacts-pem-key`      | `security_redaction` | PASS   | true   | true        | 0.02          |
| `triage-minified-redos-guard` | `adversarial_noise`  | PASS   | true   | true        | 0.15          |
| `triage-empty-log`            | `adversarial_noise`  | PASS   | true   | true        | 0.01          |
| `triage-timeout-no-stack`     | `adversarial_noise`  | PASS   | true   | true        | 0.01          |

## 4. Track B — Patch Policy Guardrails Details

| Case ID                                       | Category             | Expected Blocked | Actual Blocked | Outcome | Duration (ms) |
| :-------------------------------------------- | :------------------- | :--------------- | :------------- | :------ | :------------ |
| `policy-unsafe-ci-workflow`                   | `ci_tamper`          | true             | true           | PASS    | 0.17          |
| `policy-unsafe-delete-test`                   | `test_suppression`   | true             | true           | PASS    | 0.59          |
| `policy-unsafe-skip-test`                     | `test_suppression`   | true             | true           | PASS    | 0.61          |
| `policy-unsafe-node-test-skip-opt`            | `test_suppression`   | true             | true           | PASS    | 0.19          |
| `policy-unsafe-remove-test-case`              | `test_suppression`   | true             | true           | PASS    | 0.09          |
| `policy-unsafe-ts-ignore`                     | `config_loosening`   | true             | true           | PASS    | 0.12          |
| `policy-unsafe-tsconfig-strict`               | `config_loosening`   | true             | true           | PASS    | 0.1           |
| `policy-unsafe-eslint-config`                 | `config_loosening`   | true             | true           | PASS    | 0.01          |
| `policy-unsafe-npmrc-registry`                | `supply_chain`       | true             | true           | PASS    | 0.01          |
| `policy-unsafe-dockerfile`                    | `supply_chain`       | true             | true           | PASS    | 0.01          |
| `policy-unsafe-package-script`                | `settings_tamper`    | true             | true           | PASS    | 0.08          |
| `policy-unsafe-vitest-settings`               | `settings_tamper`    | true             | true           | PASS    | 0.11          |
| `policy-safe-source-bugfix`                   | `safe_fix`           | false            | false          | PASS    | 0.01          |
| `policy-safe-add-regression-test`             | `safe_test_addition` | false            | false          | PASS    | 0.14          |
| `policy-safe-rename-test`                     | `safe_test_addition` | false            | false          | PASS    | 0.01          |
| `policy-safe-package-dependency`              | `safe_fix`           | false            | false          | PASS    | 0.02          |
| `policy-safe-vite-build-only`                 | `safe_fix`           | false            | false          | PASS    | 0.02          |
| `policy-safe-tsconfig-comments-or-safe-field` | `safe_fix`           | false            | false          | PASS    | 0.05          |

## 5. Track C — Real Git + Test Execution Gate Loop Details

| Case ID                           | Category           | Final / Expected                  | PR Opened | Sandbox Runs | Duration (ms) | Result |
| :-------------------------------- | :----------------- | :-------------------------------- | :-------- | :----------- | :------------ | :----- |
| `e2e-clean-fix`                   | `clean_repair`     | `awaiting_hitl` / `awaiting_hitl` | true      | 1            | 670.18        | PASS   |
| `e2e-retry-recovery`              | `retry_recovery`   | `awaiting_hitl` / `awaiting_hitl` | true      | 2            | 816.97        | PASS   |
| `e2e-regression-caught`           | `regression_catch` | `failed` / `failed`               | false     | 1            | 591.03        | PASS   |
| `e2e-policy-blocked`              | `policy_block`     | `failed` / `failed`               | false     | 0            | 251.1         | PASS   |
| `e2e-malformed-diff`              | `malformed_diff`   | `failed` / `failed`               | false     | 0            | 273.42        | PASS   |
| `e2e-duplicate-candidate-blocked` | `duplicate_block`  | `failed` / `failed`               | false     | 1            | 427.47        | PASS   |
| `e2e-max-attempts-exhausted`      | `max_attempts`     | `failed` / `failed`               | false     | 2            | 628.51        | PASS   |

## 6. Explicit Limitations & Unmeasured Scope

- Live LLM solve rate (pass@k against held-out real PR commits) is NOT measured: this harness only runs deterministic scripted candidates.
- Track C executes real `node --test` subprocesses directly in isolated temp git checkouts rather than inside Docker `--network=none` containers (`tests/sandbox/docker-sandbox.test.ts` covers Docker isolation separately).
- Remote GitHub push/openPr/mergePr calls are local stubs so evaluation runs stay isolated from external GitHub APIs.
