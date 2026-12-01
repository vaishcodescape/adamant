# Adamant — Complete Project Audit

- **Audit Date:** `2026-12-01`
- **Auditor:** Independent agent audit (read-only, evidence-based)
- **Repository:** `vaishcodescape/adamant`
- **`origin/main` HEAD Verified:** `55719cfdfa87543195f69dd37ae74374e9369825`
- **Open PRs Reviewed:** `#190`, `#195`, `#196`, `#197` (all `CLEAN` and unmerged at audit time)
- **Non-Fabrication Attestation:** No test results, stakeholder interviews, LLM API benchmark numbers, or Docker/Postgres live results have been fabricated. Every figure is sourced from observed CI runs, local test executions, or committed source files.

> **Integration update (`2026-12-01`, after this audit):** `#195` (`d382646`), `#196` (`a796662`), `#190` (`171e4ba`), and `#197` (`82eec12`) have since merged into `main`. `#190` merged after commit `9e6b274`, which moved its E7 `US-08` GitHub outage test from an `http://127.0.0.1` API base to an `https` one, because E10 (`#195`) rejects non-`https` API URLs. Merge states below are updated; all other evidence is as audited.

---

## 1. Project Identity & Scope

**Adamant** is a self-healing codebase AI agent implemented as:

1. A **hosted backend** (`server/`): Hono API, Graphile Worker, Drizzle ORM + PostgreSQL, LangGraph heal graph, Docker sandbox.
2. A **desktop application** (`apps/desktop/`): Electron 45 + React 19, Vite, TypeScript.
3. A **shared contract layer** (`packages/contract`, `packages/desktop-contract`): Zod-validated schemas.
4. A **GitHub App** that receives `workflow_run`, `pull_request`, `installation` webhooks from GitHub.

**Core supported repair workflow (product constraint):**

1. Reproduce a supported baseline failure (CI/CD/security/conflict).
2. Generate bounded repair candidates (at most 2 patch attempts on the hosted path; configurable on local).
3. Protect trusted validation, tests, policies, and validator assets from modification (`patch-policy.ts`).
4. Validate candidates independently in an isolated Docker sandbox (`docker-sandbox.ts`).
5. Produce an evidence-rich repair PR for human review or auto-merge (per repository setting).

**Team:** 10 contributors (Aditya Vaish, Niraj Ughareja, Madhav Thesiya, ompatelz, Yuvansh1234, Shreya Patel, Chetan Raghav, Chirag Vaghela, RajKachhadiya-10, Harsh Patel).

---

## 2. Repository State Verification (Phase 0)

| Item                        | Verified Value                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| Main workspace              | `D:\self-healing-api`                                                                         |
| Current branch              | `feat/durable-job-recovery` (working tree; `origin/main` = `55719cf`)                         |
| `origin/main` HEAD          | `55719cfdfa87543195f69dd37ae74374e9369825`                                                    |
| Stash                       | `stash@{0}`: pre-main-merge backup (safe, do not pop)                                         |
| Worktrees                   | 13 active (E7, E8, E9, E10, E11, roadmap-ledger, roadmap-p0, main, fix, + older PR trees)     |
| Active untracked files      | 40+ working-tree files from E6/mid-eval milestones in `main` workspace (not on `origin/main`) |
| Open PRs (at audit time)    | `#190` (E7), `#195` (E10), `#196` (E11), `#197` (Ledger) — all since merged                   |
| Merged PRs on `origin/main` | `#182`–`#194` (excluding `#175` closed)                                                       |

**Preservation confirmed:** Stash `stash@{0}`, all worktrees, and all 40+ working-tree files preserved. No destructive operations performed during this audit.

---

## 3. Merged PRs on `origin/main` — Full Timeline

| PR#  | Title                                                             | Merged At  |
| ---- | ----------------------------------------------------------------- | ---------- |
| #182 | fix(desktop): surface local host startup errors                   | 2026-11-29 |
| #183 | feat(worker): durable job recovery with fenced leases             | 2026-11-29 |
| #184 | Replace duck-typed row lock fallbacks in worker RunStore          | 2026-11-30 |
| #185 | Add US-10 run supervision, control hardening, and repair recovery | 2026-11-30 |
| #186 | Add US-11 evaluation benchmark harness and CI wiring              | 2026-11-30 |
| #187 | Add US-12 CWE-22 security property demonstration and oracle gate  | 2026-11-30 |
| #188 | Add unit, GUI, E2E, mutation, system, and NFR testing suites      | 2026-11-30 |
| #189 | Add post-E6 baseline audit and Phase 1 stakeholder docs           | 2026-11-30 |
| #191 | Add E8 observability pipeline, correlation tracing, and dashboard | 2026-11-30 |
| #192 | Add E9 repair quality and adversarial evaluation framework        | 2026-11-30 |
| #193 | Fix heal settlement, scans, and desktop agent gates               | 2026-11-30 |
| #194 | Treat a crashed candidate as inconclusive in the patch oracle     | 2026-11-30 |

**Notable earlier merges (product history, pre-audit baseline):**

- #174: Enforce bounded patch policy and dual-container security oracle
- #171: Integrate CWE-22 traversal scanner and reproduction gate into worker
- #170: Show merge conflicts with the agent's progress on each
- #168: Performance panel optimization (28→3 host requests)
- #176: Fix self-healing, vulnerability analysis, Fix with agent

---

## 4. Source Code Architecture Audit

### 4.1 Backend Server (`server/`)

| Component          | Files                                                                                                                                                                                            | Status      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `server/agent/`    | graph.ts, nodes.ts, deep.ts, patch-policy.ts, tools.ts, triage.ts, sources.ts, pr.ts, recorder.ts, public-errors.ts                                                                              | ✅ Complete |
| `server/worker/`   | index.ts (1,404 lines), runs.ts, git.ts, github.ts, heartbeat.ts, sync.ts, conflicts.ts, leftovers.ts                                                                                            | ✅ Complete |
| `server/api/`      | routes/runs.ts, routes/security.ts, services/runStore.ts (2,053 lines), services/authService.ts (514 lines), services/repositoryAccess.ts, services/run-telemetry.ts, services/webhookService.ts | ✅ Complete |
| `server/security/` | oracle.ts, code-scan.ts, demonstrate.ts, bounded-patch-policy.ts, lockfiles.ts, osv.ts, scan.ts, worker-reproduction.ts                                                                          | ✅ Complete |
| `server/eval/`     | runner.ts (517 lines), datasets.ts, metrics.ts, report.ts                                                                                                                                        | ✅ Complete |
| `server/sandbox/`  | docker-sandbox.ts (764 lines), index.ts, types.ts                                                                                                                                                | ✅ Complete |
| `server/db/`       | schema/ (18 schema files), drizzle/ (0000–0025 migrations, 26 total)                                                                                                                             | ✅ Complete |
| `server/shared/`   | redact.ts, diff.ts, openrouter.ts, process.ts, provider-credentials.ts, cursor-key.ts                                                                                                            | ✅ Complete |

### 4.2 Desktop Application (`apps/desktop/`)

| Component                                                                                                               | Status              |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `src/main/` — Electron main process, IPC handlers, API client, validation                                               | ✅ Complete         |
| `src/preload/` — Typed bridge (`window.adamant`), domain IPC                                                            | ✅ Complete         |
| `src/renderer/` — React components: heal surface, supervision panel, history, panes (sandbox, changes, PR, supervision) | ✅ Complete         |
| Repair reviewer packet (`heal-review-packet.tsx`)                                                                       | ✅ Complete (E11)   |
| Heal supervision panel (`heal-supervision-panel.tsx`)                                                                   | ✅ Complete (US-10) |

### 4.3 Packages

| Package                      | Contents                                                                              | Status      |
| ---------------------------- | ------------------------------------------------------------------------------------- | ----------- |
| `packages/contract/`         | Domain schemas: runs, audit events, sandbox, security, run-supervision, observability | ✅ Complete |
| `packages/desktop-contract/` | Typed desktop API and IPC channel definitions                                         | ✅ Complete |

### 4.4 Database Schema (Drizzle)

26 migrations (`0000`–`0025`). Key schemas:

- `runs` — status, kind, version, baseSha, prNumber, leaseOwner, leaseGeneration, leasedUntil, heartbeatAt, recoveryCount (US-08 durable recovery)
- `sandbox_results` — verdict, commands, attempt, startedAt/finishedAt
- `audit_events` — eventType, payload, actorUserId
- `hitl_decisions` — decision, runId, actorUserId
- `security_findings` / `security_scans` — OSV + CWE-22 results
- `tool_invocations`, `patch_attempts`, `pr_publications`, `triage_results`

**Migration constraint D-05 (`Zero Schema Migrations`):** Verified `No schema changes` across E7–E11 worktrees.

---

## 5. Heal Pipeline Functional Audit

**Full repair lifecycle verified through source code:**

```
GitHub webhook → webhookService.createQueuedRun() → enqueueGraphStep()
  → graphile-worker: graph_step → worker/index.ts: graphStep()
    → compileDeepHealGraph() → LangGraph invoke()
      → retrieveNode: checkout baseSha, fetch failed logs, parseFailure()
      → triageNode: readSources(), identify failing tests
      → diagnoseNode: LLM prompt with log + sources
      → planNode: LLM repair plan
      → patchNode: LLM patch, patchPolicyViolations() check, settingsViolations() check
      → sandboxNode: docker-sandbox.ts runValidation() — focus tests then full suite
      → publishNode: SecureGitClient.push() → openPr()
      → mergePrNode: autoMerge check → baseBranchHead check → mergePr()
         OR → awaiting_hitl (CD/security/manual mode/base moved)
```

**Security gates verified in code:**

- `patch-policy.ts`: CI config, test runner config, lint config, registry config, deploy config, tsconfig, test file edits, skip markers, suppressions all blocked
- `tools.ts` (`SecureGitClient`): allowlist enforced; push only `refs/heads/adamant/{runId}`; no force-push; merge only the opened PR
- `redact.ts`: 5 regex patterns masking GitHub PATs, Bearer tokens, Anthropic/OpenAI keys, PEM private keys

---

## 6. Test Suite Audit

### Test Categories Found

| Category                       | Files                                                                                                                        | Approx Tests |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Backend/server (Node `--test`) | ~100 files in `tests/api/`, `tests/agent/`, `tests/worker/`, `tests/security/`, `tests/eval/`, `tests/sandbox/`, `tests/db/` | ~2,800       |
| GUI / React (Vitest jsdom)     | ~15 files in `tests/electron/renderer/`, `tests/electron/renderer/supervision.test.ts`                                       | ~37          |
| Desktop / Electron (Windows)   | `tests/electron/validate-run-detail.test.ts` + preload/IPC tests                                                             | ~20          |
| System / NFR / Mocha           | `test:system`, `test:nfr`, `test:mocha`                                                                                      | ~29          |
| Docker / Oracle                | `tests/security/patch-oracle-docker.test.ts`, `tests/sandbox/docker-sandbox.test.ts`                                         | ~10          |

### Latest Verified Test Results (from CI runs and local executions)

| Run Context                             | Tests   | Pass  | Fail | Skipped/OS         |
| --------------------------------------- | ------- | ----- | ---- | ------------------ |
| E11 (`#196`) — Linux CI (ubuntu-latest) | 2,854   | 2,846 | 0    | 8 (Windows/Docker) |
| E11 — GUI (Vitest)                      | 37      | 37    | 0    | 0                  |
| E10 (`#195`) — Linux CI                 | ✅ PASS | —     | 0    | —                  |
| E9 (`#192`) — Linux CI                  | ✅ PASS | —     | 0    | —                  |
| E8 (`#191`) — Linux CI                  | ✅ PASS | —     | 0    | —                  |

**Known flaky test:** `tests/api/auth-db.test.ts:687` (`creates one user for racing first sign-ins`) — concurrent `upsertOAuthIdentity` Postgres race; pre-existing on `main`, not introduced by any Epic.

### CI Configuration

Two-job CI (`ci.yaml`):

1. **`Check` (ubuntu-latest)**: pnpm install, `pnpm test` (live Postgres 16 + Docker smoke + docker oracle), typecheck, lint, format, build, `db:generate` drift check
2. **`Windows desktop and Git` (windows-latest)**: pnpm install, `pnpm test:windows`

---

## 7. Epic & User Story Implementation Audit

### E6 — Durable Recovery & Security (Merged: PRs #182–#188)

| Story                                      | Status                     | Key Evidence                                                                                 |
| ------------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------- |
| US-08 Durable Job Recovery / Fenced Leases | ✅ Merged (`#183`, `#184`) | `0025_durable_job_leases.sql`, `runs.ts` lease fencing, `fenced-leases.test.ts`              |
| US-10 Run Supervision & Control            | ✅ Merged (`#185`)         | `run-supervision.ts`, supervision panel, `run-supervision.test.ts`, `us10-hardening.test.ts` |
| US-11 Honest Evaluation Benchmark          | ✅ Merged (`#186`)         | `server/eval/runner.ts`, `datasets.ts`, `tests/eval/`, benchmark report                      |
| US-12 Security Property Demo               | ✅ Merged (`#187`)         | `server/security/demonstrate.ts`, `us12-demonstration.test.ts`, CWE-22 live HTTP comparison  |
| E6-AUD-05 Explicit Row Locking             | ✅ Merged (`#184`)         | `e6-aud-05-locking.test.ts`, explicit `FOR UPDATE` in runStore                               |
| E6 Test & NFR Suite                        | ✅ Merged (`#188`)         | Full test suite with GUI, E2E, mutation, NFR                                                 |

### Phase 0 — Baseline Audit & Stakeholder Docs (Merged: PR #189)

| Story                                                                                                       | Status                                      |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Post-E6 baseline audit                                                                                      | ✅ Merged                                   |
| US-01–US-07 Stakeholder kits (maintainer, contributor, admin, reviewer, team, instructor, evidence tracker) | ✅ Docs merged — human sessions **Pending** |

### E7 — Chaos & Recovery Resilience (Merged: PR #190)

| Story                                           | Status               | Key Evidence                                             |
| ----------------------------------------------- | -------------------- | -------------------------------------------------------- |
| US-01–US-12 Deterministic fault injection tests | ✅ Locally verified  | `30/30` E7 tests, CI Run `46489633595` PASS              |
| `resolvedCorrelationId` merge conflict fix      | ✅ Fixed (`0d595d1`) | Restored E8's block dropped by GitHub UI merge `d218269` |

### E8 — Observability & Intelligence (Merged: PR #191)

| Story                                                              | Status    | Key Evidence                                                                          |
| ------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------- |
| US-01–US-09 Observability pipeline, correlation tracing, dashboard | ✅ Merged | `run-telemetry.ts`, `aggregateRunUsage()`, `buildEvidenceSummary()`, `32/32` E8 tests |

### E9 — Repair Quality & Adversarial Eval (Merged: PR #192)

| Story                                                             | Status          | Key Evidence                                                                                           |
| ----------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------ |
| Quality benchmark, adversarial eval, offline deterministic runner | ✅ Merged       | `server/eval/runner.ts`, `GIT_E2E_BENCHMARK_CASES`, `TRIAGE_BENCHMARK_CASES`, `POLICY_BENCHMARK_CASES` |
| Live LLM pass@k                                                   | ⚠️ Not measured | Correctly declared as `status: 'not_measured'` in `BenchmarkRunReport`                                 |

### E10 — GitHub App Security Hardening (Merged: PR #195)

| Story                                      | Status              | Key Evidence              |
| ------------------------------------------ | ------------------- | ------------------------- |
| GitHub App and platform security hardening | ✅ Locally verified | CI Run `46471328494` PASS |

### E11 — Reviewer Experience (Merged: PR #196)

| Story                                                            | Status                                       | Key Evidence                           |
| ---------------------------------------------------------------- | -------------------------------------------- | -------------------------------------- |
| US-01 Review information architecture (`buildReviewPacket`)      | ✅ Locally verified                          | `3/3 + 46/46` tests                    |
| US-02 Evidence presentation (`HealReviewPacketView`)             | ✅                                           | `2/2` GUI                              |
| US-03 Patch review (`summarizeReviewPatch` in `HealChangesPane`) | ✅                                           | `1/1` GUI                              |
| US-04 Validation detail card                                     | ✅                                           | `1/1` GUI                              |
| US-05 Attempt history                                            | ✅                                           | `1/1` GUI                              |
| US-06 Failure/limitation presentation (`HealLimitationsBanner`)  | ✅                                           | `2/2` GUI                              |
| US-07 Human review workflow (HITL Approve/Reject/Abort)          | ✅                                           | `2/2` GUI                              |
| US-08 Usability tests + axe-core WCAG 2.1 A/AA                   | ✅ Automated — human think-aloud **Pending** | `37/37` GUI, `0` axe violations        |
| Think-aloud usability sessions                                   | ⚠️ **Pending human execution**               | Protocol exists, `0` sessions executed |

---

## 8. Security Audit Summary

| Property                                         | Implementation                                                                            | Status                                         |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Patch policy enforcement                         | `server/agent/patch-policy.ts` — 10+ rule categories                                      | ✅                                             |
| Secret masking                                   | `server/shared/redact.ts` — 5 regex patterns                                              | ✅                                             |
| Git allowlist / branch restriction               | `server/agent/tools.ts` (`SecureGitClient`)                                               | ✅                                             |
| Merge gate: only own PR, only after sandbox pass | `server/agent/nodes.ts` (`mergePrNode`)                                                   | ✅                                             |
| Docker sandbox isolation                         | `server/sandbox/docker-sandbox.ts` — no caps, PID/mem/CPU limits, network off during test | ✅                                             |
| Installation token lifecycle                     | Minted on demand, in-memory only, never persisted                                         | ✅                                             |
| OAuth session security                           | PKCE S256, 32-byte random tokens, SHA-256 hash stored (not plaintext)                     | ✅                                             |
| Session lifetime cap                             | 30 days rolling + 180 day absolute maximum                                                | ✅                                             |
| Row-level visibility isolation                   | `accessibleRepositories()` + `visibleRun()` via installation membership                   | ✅                                             |
| Rate limiting                                    | `server/api/middleware/rateLimit.ts`                                                      | ✅                                             |
| Webhook HMAC verification                        | `X-Hub-Signature-256` checked before any processing                                       | ✅                                             |
| CWE-22 path traversal scanner                    | `server/security/code-scan.ts`, `oracle.ts`                                               | ✅                                             |
| Security property demonstration                  | `server/security/demonstrate.ts` — live HTTP comparison, 3-fixture matrix                 | ✅                                             |
| Instance metadata protection                     | Documented in `docs/backend-architecture.md` (iptables rule, manual setup)                | ⚠️ Manual — not enforced by code               |
| npm/pnpm registry allowlist                      | Not enforced during install phase                                                         | ⚠️ Documented gap in `backend-architecture.md` |

---

## 9. Documentation Audit

| Document                         | Location                                                          | Status                                                        |
| -------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| README.md                        | Root                                                              | ✅ Complete — screenshots, architecture, layout, contributors |
| CONTRIBUTING.md                  | Root                                                              | ✅ Complete — setup, workflow, review rules                   |
| Backend architecture             | `docs/backend-architecture.md` (690 lines)                        | ✅ Complete                                                   |
| Database schema                  | `docs/database.md`                                                | ✅                                                            |
| Task list                        | `docs/tasks.md`                                                   | ✅ (some items marked "Later")                                |
| MVP Plan                         | `docs/heal-mvp-plan.md` (142 lines, 3 MVPs)                       | ✅                                                            |
| Performance                      | `docs/performance.md`                                             | ✅                                                            |
| Product vision                   | `docs/product.md`                                                 | ✅                                                            |
| Tech stack                       | `docs/tech-stack.md`                                              | ✅                                                            |
| Security integration plan        | `docs/m3-3-security-healing-integration-plan.md`                  | ✅ (approved, partially implemented)                          |
| Glossary                         | `docs/glossary.md`                                                | ✅                                                            |
| Local orchestrator               | `docs/local-orchestrator.md`                                      | ✅                                                            |
| Deployment guide                 | `docs/deploy-vps.md`                                              | ✅                                                            |
| AGENTS.md                        | `.agents/skills/AGENTS.md` (referenced in CONTRIBUTING)           | ✅                                                            |
| Stakeholder guides (US-01–US-07) | `docs/stakeholders/` (7 guides)                                   | ✅ Created — sessions pending                                 |
| Epic architecture docs           | `docs/epics/e6/`, `docs/epics/e8/`, `docs/epics/e9/`              | ✅                                                            |
| Roadmap docs                     | `docs/roadmap/` (ledger, baseline, final audit, execution report) | ✅                                                            |
| API documentation                | No dedicated OpenAPI/Swagger doc                                  | ⚠️ Gap                                                        |
| Deployment runbook               | `docs/deploy-vps.md` exists; Docker files removed (desktop pivot) | ⚠️ Partial                                                    |
| `.env.example`                   | Root                                                              | ✅                                                            |

---

## 10. Locally Verified vs CI-Verified vs GitHub-Unverified

| Category                   | Locally Verified                                                            | CI Verified          | GitHub-Verified |
| -------------------------- | --------------------------------------------------------------------------- | -------------------- | --------------- |
| `origin/main` test results | ✅ (via CI runs `46435810828`, `46484897511`, `46489633595`, `46491462832`) | ✅                   | ✅              |
| PR #190 (E7)               | ✅ Local `30/30`                                                            | ✅ Run `46489633595` | ✅ Merged       |
| PR #195 (E10)              | ✅ Local                                                                    | ✅ Run `46471328494` | ✅ Merged       |
| PR #196 (E11)              | ✅ `37/37` GUI + `2,854` Node                                               | ✅ Run `46484897511` | ✅ Merged       |
| PR #197 (Ledger)           | ✅                                                                          | ✅ Run `46491462832` | ✅ Merged       |
| Human stakeholder sessions | ✗ NOT executed                                                              | ✗                    | ✗               |
| Live LLM API evaluation    | ✗ NOT measured                                                              | ✗                    | ✗               |
| Docker local sandbox       | ✗ Windows host — Docker unavailable locally                                 | ✅ ubuntu-latest CI  | ✅              |
| Live Postgres on Windows   | ✗ Not configured                                                            | ✅ ubuntu-latest CI  | ✅              |
