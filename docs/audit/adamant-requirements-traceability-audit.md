# Adamant — Requirements Traceability Audit

- **Audit Date:** `2026-12-01`
- **Methodology:** Each requirement traced from source document → implementation file → test file → CI evidence. Status is evidence-based only.
- **Source Documents:** `docs/tasks.md`, `docs/heal-mvp-plan.md`, `docs/product.md`, `docs/m3-3-security-healing-integration-plan.md`, `docs/roadmap/adamant-next-roadmap.md`, Epic architecture docs.

---

## 1. Core System Requirements (from `docs/tasks.md` / `docs/product.md`)

| Req ID | Requirement                                                                         | Implementation                                                                     | Tests                                                                                             | CI Status  |
| ------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------- |
| R-01   | Failed Actions workflow_run → webhook → queued run → graph_step                     | `server/api/webhooks/github.ts`, `webhookService.ts`, `jobs.ts`, `worker/index.ts` | `tests/api/webhooks.test.ts`, `tests/api/webhook-store.test.ts`                                   | ✅ CI Pass |
| R-02   | LangGraph heal graph: retrieve → diagnose → plan → patch → sandbox → openPr → merge | `server/agent/graph.ts`, `nodes.ts`, `deep.ts`                                     | `tests/agent/graph.test.ts`, `tests/agent/deep.test.ts`, `tests/agent/heal-loop.test.ts`          | ✅ CI Pass |
| R-03   | Only merge `adamant/{run_id}` branches; no force-push; no push to main              | `server/agent/tools.ts` (`SecureGitClient`)                                        | `tests/agent/heal-auth.test.ts`                                                                   | ✅ CI Pass |
| R-04   | Sandbox pass required before PR is merged                                           | `server/agent/nodes.ts` (`mergePrNode`), `server/worker/runs.ts`                   | `tests/worker/merge-gate-db.test.ts`                                                              | ✅ CI Pass |
| R-05   | Allowlisted tools; logged with run_id; unknown tools fail closed                    | `server/agent/tools.ts`                                                            | `tests/agent/patch-policy.test.ts`                                                                | ✅ CI Pass |
| R-06   | Do not weaken tests; block CI/test/lint config edits                                | `server/agent/patch-policy.ts`                                                     | `tests/security/bounded-patch-policy.test.ts`, `tests/security/bounded-patch-integration.test.ts` | ✅ CI Pass |
| R-07   | PR body: cause, evidence, fix, verified, not checked                                | `server/agent/pr.ts`                                                               | `tests/agent/pr.test.ts`                                                                          | ✅ CI Pass |
| R-08   | Duplicate webhook → delivery_id PK dedup → no second run                            | `server/api/services/webhookStore.ts`                                              | `tests/api/webhooks.test.ts`                                                                      | ✅ CI Pass |
| R-09   | Merged PR (not ours) → store delivery for CLI; no heal                              | `server/api/webhooks/github.ts`                                                    | `tests/api/webhooks.test.ts`                                                                      | ✅ CI Pass |
| R-10   | Installation tokens: minted on demand, in-memory only, never stored                 | `server/worker/github.ts` (`createGitHubClient`)                                   | `tests/worker/github.test.ts`                                                                     | ✅ CI Pass |
| R-11   | Activity SSE (`GET /activity`) streams deliveries + audit events                    | `server/api/routes/activity.ts`, `services/activityService.ts`                     | `tests/api/activity.test.ts`, `tests/api/stage-telemetry-sse.test.ts`                             | ✅ CI Pass |
| R-12   | HITL: CD and security runs always wait for review                                   | `server/agent/nodes.ts` (`mergePrNode` CD/security guard)                          | `tests/api/hitl.test.ts`                                                                          | ✅ CI Pass |
| R-13   | OAuth + session auth: GitHub OAuth, PKCE S256, 32-byte tokens, SHA-256 hash         | `server/api/services/authService.ts`                                               | `tests/api/auth.test.ts`, `tests/api/auth-db.test.ts`, `tests/api/auth-oauth.test.ts`             | ✅ CI Pass |

---

## 2. MVP Plan Requirements (from `docs/heal-mvp-plan.md`)

### MVP 1 — Faster CI Heals

| Step                                | Requirement                                                       | Implementation                                                    | Status         |
| ----------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- | -------------- |
| Step 0: Run kind                    | `kind` column (`ci`, `cd`, `security`, `conflict`) + badge        | `db/schema/runs.ts`, `packages/contract`, `heal-status-badge.tsx` | ✅ Implemented |
| Step 1.1: Baseline timings          | `scripts/heal-timings.mjs`                                        | `scripts/heal-timings.mjs`, `tests/heal-timings.test.ts`          | ✅ Implemented |
| Step 1.2: Focus tests first         | `focusTestCommand` passed to sandbox; focus run before full suite | `server/worker/focus.ts`, `server/agent/nodes.ts`                 | ✅ Implemented |
| Step 1.3: Type-check/lint fast path | Fail-fast for type/lint errors without full test run              | `server/agent/triage.ts`                                          | ✅ Implemented |
| Step 1.4: Flaky baseline detection  | "Could not reproduce" before repair                               | `server/agent/nodes.ts` (`retrieveNode` empty-log check)          | ✅ Implemented |

### MVP 2 — CD Healing

| Step                                | Requirement                                           | Implementation                          | Status         |
| ----------------------------------- | ----------------------------------------------------- | --------------------------------------- | -------------- |
| Step 2.1: Deploy workflow detection | `kind = 'cd'` triggered by failed deploy workflow_run | `server/api/services/webhookService.ts` | ✅ Implemented |
| Steps 2.2–2.5: CD HITL gate         | CD runs always await_hitl; never auto-merge           | `server/agent/nodes.ts` (`mergePrNode`) | ✅ Implemented |

### MVP 3 — Vulnerability Fixes (OSV)

| Step                                   | Requirement                                          | Implementation                                                                    | Status         |
| -------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- | -------------- |
| Step 3.1: OSV lockfile scan            | Daily scan via `security_scan` job                   | `server/security/lockfiles.ts`, `osv.ts`, `scan.ts`                               | ✅ Implemented |
| Steps 3.2–3.4: Vulnerability repair PR | `kind = 'security'`; always await_hitl               | `server/security/upgrade.ts`, `server/worker/index.ts`                            | ✅ Implemented |
| Step 3.5: Security findings UI         | `GET /repositories/:id/vulnerabilities` + Fix button | `server/api/routes/security.ts`, `apps/desktop/src/renderer/components/security/` | ✅ Implemented |

---

## 3. M3-3 Security Healing Integration Requirements

> **Important:** `docs/m3-3-security-healing-integration-plan.md` documents an **approved architecture** for CWE-22 code vulnerability healing integration. Status below reflects actual implementation, not the plan's aspirational state.

| Phase                                                               | Requirement              | Plan Phase | Status                                                                                          |
| ------------------------------------------------------------------- | ------------------------ | ---------- | ----------------------------------------------------------------------------------------------- |
| A: `enqueueGraphStep` + `codeVulnerabilityRepair`                   | Jobs plumbing            | Phase A    | ✅ Implemented (`server/api/services/jobs.ts`, `server/api/services/run-job-payload.ts`)        |
| A: `graphStep` parse + SHA validation                               | Worker parse             | Phase A    | ✅ Implemented (`server/worker/index.ts`)                                                       |
| B: `scanSourceCode()` → `upsertCodeFinding()` in `securityScanStep` | Scanner integration      | Phase B    | ⚠️ **NOT YET IMPLEMENTED** in `securityScanStep`                                                |
| C: `server/security/worker-reproduction.ts`                         | Worker-side reproduction | Phase C    | ✅ File exists                                                                                  |
| C: Reproduction gate in `graphStep` before `createRunProviders`     | Gate                     | Phase C    | ✅ Implemented                                                                                  |
| D: `POST /repositories/:id/code-vulnerabilities/:findingId/fix`     | API route                | Phase D    | ⚠️ **NOT YET IMPLEMENTED** in production routes                                                 |
| D: M3-2 fields in `GET /vulnerabilities`                            | Oracle status fields     | Phase D    | ⚠️ **PARTIAL**                                                                                  |
| E: `markFindingStatus()` store method                               | Lifecycle                | Phase E    | ✅ Implemented                                                                                  |
| E: Completion hooks in `graphStep` and `settleHitlMerge`            | Lifecycle                | Phase E    | ✅ Implemented                                                                                  |
| F: Integration tests + regression                                   | Validation               | Phase F    | ✅ Tests exist: `tests/security/worker-reproduction.test.ts`, `tests/security/pipeline.test.ts` |

**Gap Summary:** M3-3 Phases B and D are the primary outstanding implementation gaps for the full CWE-22 code vulnerability healing end-to-end flow.

---

## 4. Epics E6–E11 Requirements Traceability

### E6 — US-08 Durable Job Recovery

| Requirement                                               | Implementation                                                        | Test                                     | Status         |
| --------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- | -------------- |
| Fenced leases — worker claims run with generation counter | `server/worker/runs.ts` (`reclaimExpiredLeases`, `FencedWorkerError`) | `tests/worker/fenced-leases.test.ts`     | ✅ Merged #183 |
| Heartbeat updates while running                           | `server/worker/heartbeat.ts`                                          | `tests/worker/durable-recovery.test.ts`  | ✅             |
| Stale lease recovery + run resume                         | `reclaim_expired_leases` cron in `worker/index.ts`                    | `tests/worker/durable-recovery.test.ts`  | ✅             |
| Explicit `FOR UPDATE` row locking in RunStore             | `server/worker/runs.ts` (all claim methods)                           | `tests/worker/e6-aud-05-locking.test.ts` | ✅ Merged #184 |

### E7 — Chaos & Recovery Resilience

| Requirement                                             | Implementation                                                 | Test                                                | Status           |
| ------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- | ---------------- |
| Deterministic fault injection suite (12 US stories)     | `tests/worker/`, `tests/api/`, `tests/agent/` (chaos variants) | `tests/worker/e6-aud-05-locking.test.ts` + E7 suite | ✅ PR #190 CLEAN |
| `resolvedCorrelationId` derivation preserved post-merge | `server/worker/index.ts` (commit `0d595d1`)                    | `tests/api/run-supervision.test.ts`                 | ✅               |

### E8 — Observability & Intelligence

| Requirement                                        | Implementation                         | Test                                   | Status         |
| -------------------------------------------------- | -------------------------------------- | -------------------------------------- | -------------- |
| `aggregateRunUsage()` from audit events            | `server/api/services/run-telemetry.ts` | `tests/api/run-supervision.test.ts`    | ✅ Merged #191 |
| `buildEvidenceSummary()` with uncertainty flags    | `run-telemetry.ts`                     | `tests/api/run-supervision-db.test.ts` | ✅             |
| `deriveWorkerLease()` lease state from run columns | `run-telemetry.ts`                     | `tests/api/run-supervision.test.ts`    | ✅             |

### E9 — Repair Quality & Adversarial Eval

| Requirement                                                                    | Implementation                                 | Test          | Status                               |
| ------------------------------------------------------------------------------ | ---------------------------------------------- | ------------- | ------------------------------------ |
| Triage benchmark (location accuracy, redaction, failing test recall/precision) | `server/eval/runner.ts` `runTriageBenchmark()` | `tests/eval/` | ✅ Merged #192                       |
| Policy benchmark (patch allowed/blocked confusion matrix)                      | `runPolicyBenchmark()`                         | `tests/eval/` | ✅                                   |
| Git E2E benchmark (scripted candidates, real git subprocesses)                 | `runGitE2EBenchmark()`                         | `tests/eval/` | ✅                                   |
| Live LLM pass@k                                                                | Declared as `status: 'not_measured'`           | —             | ⚠️ Not measured (correctly declared) |

### E10 — GitHub App Security Hardening

| Requirement                   | Implementation                                        | Test              | Status           |
| ----------------------------- | ----------------------------------------------------- | ----------------- | ---------------- |
| GitHub App security hardening | `server/security/oracle.ts`, bounded patch, E10 suite | `tests/security/` | ✅ PR #195 CLEAN |

### E11 — Reviewer Experience

| Requirement                                                     | Implementation                                                      | Test                                          | Status                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------- | -------------------------- |
| Unified `buildReviewPacket()` for all 9 canonical review facets | `server/agent/pr.ts`, `packages/contract/src/run-supervision.ts`    | `tests/electron/renderer/supervision.test.ts` | ✅ PR #196 CLEAN           |
| `HealReviewPacketView` with provenance labels                   | `apps/desktop/src/renderer/components/heals/heal-review-packet.tsx` | GUI tests                                     | ✅                         |
| `HealChangesPane` patch summary bar                             | `apps/desktop/src/renderer/components/heals/panes/changes-pane.tsx` | GUI tests                                     | ✅                         |
| `HealLimitationsBanner`                                         | `heal-supervision-panel.tsx`                                        | GUI tests                                     | ✅                         |
| HITL confirmation modal with active warnings                    | `HealSupervisionPanel`                                              | `e11-us07-human-review-workflow.test.tsx`     | ✅                         |
| axe-core WCAG 2.1 A/AA (0 violations)                           | `tests/electron/renderer/e11-us08-usability-a11y.test.tsx`          | 37/37 GUI                                     | ✅                         |
| Human think-aloud usability sessions                            | Protocol doc in PR #196                                             | —                                             | ⚠️ **0 sessions executed** |

---

## 5. Traceability Gap Summary

| Gap                                                               | Category         | Action                                       |
| ----------------------------------------------------------------- | ---------------- | -------------------------------------------- |
| M3-3 Phase B: `scanSourceCode` not called from `securityScanStep` | Engineering      | Implement per approved plan                  |
| M3-3 Phase D: `POST /code-vulnerabilities/:id/fix` route missing  | Engineering      | Implement per approved plan                  |
| All stakeholder sessions (C-01..C-08)                             | Academic/Process | Execute with real humans                     |
| Live LLM pass@k                                                   | Evaluation       | Requires provider API key + held-out dataset |
| Sprint/Scrum artifacts                                            | Academic/Process | Produce if course-required                   |
