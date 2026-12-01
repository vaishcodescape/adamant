# Adamant — Remaining Work Register

- **Audit Date:** `2026-12-01`
- **Repository HEAD:** `origin/main` @ `55719cfdfa87543195f69dd37ae74374e9369825`
- **Classification Key:** 🔴 Critical Blocker | 🟠 High | 🟡 Medium | 🟢 Low / Informational

> **Integration update (`2026-12-01`, after this audit):** `#195` (`d382646`), `#196` (`a796662`), `#190` (`171e4ba`), and `#197` (`82eec12`) have since merged into `main`. `#190` merged after commit `9e6b274`, which moved its E7 `US-08` GitHub outage test from an `http://127.0.0.1` API base to an `https` one, because E10 (`#195`) rejects non-`https` API URLs. Merge states below are updated; all other evidence is as audited.

---

## Section A — Critical Blockers (Must resolve before project declaration)

| ID   | Category    | Description                                                           | Evidence                                | Severity | Required Action                  | Complexity |
| ---- | ----------- | --------------------------------------------------------------------- | --------------------------------------- | -------- | -------------------------------- | ---------- |
| A-01 | Integration | PR #190 (E7 chaos/resilience tests) not yet merged into `origin/main` | PR open, `CLEAN`, CI `46489633595` PASS | 🟠       | ✅ Resolved: merged `2026-12-01` | Low        |
| A-02 | Integration | PR #195 (E10 GitHub App security hardening) not yet merged            | PR open, `CLEAN`, CI `46471328494` PASS | 🟠       | ✅ Resolved: merged `2026-12-01` | Low        |
| A-03 | Integration | PR #196 (E11 reviewer experience) not yet merged                      | PR open, `CLEAN`, CI `46484897511` PASS | 🟠       | ✅ Resolved: merged `2026-12-01` | Low        |
| A-04 | Integration | PR #197 (Roadmap ledger final audit) not yet merged                   | PR open, `CLEAN`, CI `46491462832` PASS | 🟡       | ✅ Resolved: merged `2026-12-01` | Low        |

**Merge order recommendation:** `#190` → `#195` → `#196` → `#197` (actual order: `#195` → `#196` → `#190` → `#197`; all merged `2026-12-01`)

---

## Section B — Engineering Gaps

| ID   | Category         | Description                                                                                                                        | Evidence                                                                                      | Severity | Required Action                                                                                      | Complexity |
| ---- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| B-01 | Security         | npm/pnpm registry allowlist not enforced during sandbox install phase; arbitrary internet access possible                          | `docs/backend-architecture.md` notes this; no code enforcement                                | 🟠       | Add network policy or registry allow-list during install                                             | Medium     |
| B-02 | Security         | Instance metadata endpoint (`169.254.169.254`) protection requires manual iptables rule; not automated or verified in code         | `docs/backend-architecture.md` documents but does not enforce                                 | 🟠       | Add infra automation (Terraform/cloud policy) or CI check                                            | High       |
| B-03 | Observability    | Live USD cost of model calls is `status: 'unavailable'` in all production runs (no pricing table configured)                       | `run-telemetry.ts` `aggregateRunUsage()` returns cost as unavailable                          | 🟡       | Configure `OPENAI_API_KEY`-tier pricing table or accept as known limitation                          | Medium     |
| B-04 | Evaluation       | Live LLM API evaluation (`pass@k`, real PR commits, USD cost) not measured                                                         | `runner.ts` `liveLlmEvaluation.status = 'not_measured'`; correctly declared                   | 🟡       | Configure provider API key and run `scripts/benchmark-eval.mjs` against held-out dataset             | High       |
| B-05 | Resilience       | `markFindingFixed` not called if worker crashes between `markFinished` and finding lifecycle hook                                  | `m3-3-security-healing-integration-plan.md` §12 Known Limitations                             | 🟢       | Idempotent re-settling; acceptable; documented                                                       | Low        |
| B-06 | Performance      | No shared repository mirror; each heal performs `git fetch` from scratch                                                           | `docs/performance.md` "Later" section                                                         | 🟢       | Low priority; addressed in later milestone                                                           | Medium     |
| B-07 | Reliability      | Known flaky test: `auth-db.test.ts:687` concurrent `upsertOAuthIdentity` Postgres race                                             | Pre-existing on `main`; retried with `gh run rerun --failed`                                  | 🟢       | Add test retry annotation or stabilize concurrent upsert                                             | Low        |
| B-08 | M3-3 Integration | CWE-22 `scanSourceCode()` integration into the scheduled `security_scan` worker job is **not implemented in production** (Phase B) | Phases A, C, E, F implemented; Phase B (`securityScanStep` integration) missing               | 🟠       | Implement M3-3 Phase B per approved plan                                                             | High       |
| B-09 | M3-3 Integration | `POST /repositories/:id/code-vulnerabilities/:findingId/fix` API route not implemented in production                               | Same plan; CWE-22 live healing trigger is stubbed                                             | 🟠       | Implement C-2 route per M3-3 plan                                                                    | High       |
| B-10 | Scope            | Python, Go, Rust repository repair engines deferred                                                                                | `docs/heal-mvp-plan.md` §Not in the MVP; `docs/m3-3-security-healing-integration-plan.md` §12 | 🟢       | Explicitly deferred; note in project documentation                                                   | —          |
| B-11 | Desktop          | `apps/desktop/src/main/` working tree has 20+ unstaged modifications not on `origin/main`                                          | `git status --short` output                                                                   | 🟡       | Determine if these modifications belong to a future Epic PR or should be discarded; do not lose work | Medium     |

---

## Section C — Academic / Course-Process Gaps

| ID   | Category               | Description                                                                                                                                                                    | Evidence                                                                     | Severity | Required Action                                                     | Owner     |
| ---- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- | --------- |
| C-01 | Stakeholder Validation | Maintainer interview (US-01) not executed with real humans                                                                                                                     | `docs/stakeholders/us-01-maintainer-interview-guide.md` exists; `0` sessions | 🟠       | Execute with ≥1 real maintainer; record findings per guide template | Team      |
| C-02 | Stakeholder Validation | Contributor interview (US-02) not executed                                                                                                                                     | Same pattern                                                                 | 🟠       | Execute with ≥1 contributor                                         | Team      |
| C-03 | Stakeholder Validation | GitHub admin permission workshop (US-03) not executed                                                                                                                          | `us-03` guide complete                                                       | 🟠       | Run workshop with admin; record least-privilege card outcomes       | Team      |
| C-04 | Stakeholder Validation | Reviewer walkthrough kit (US-04) not executed                                                                                                                                  | `us-04` guide complete                                                       | 🟡       | Execute structured walkthrough; record findings                     | Team      |
| C-05 | Stakeholder Validation | Team contract workshop (US-05) not executed                                                                                                                                    | `us-05` guide complete                                                       | 🟡       | Conduct team session                                                | Team      |
| C-06 | Stakeholder Validation | Instructor clarification brief (US-06) not submitted/executed                                                                                                                  | `us-06` brief complete                                                       | 🟡       | Submit to instructor; record response                               | Team      |
| C-07 | Stakeholder Validation | Evidence tracker (US-07) not populated with real session data                                                                                                                  | `us-07` tracker template complete; all entries show `0 sessions`             | 🟡       | Populate with real session data after C-01–C-06                     | Team      |
| C-08 | Usability              | Think-aloud usability sessions (E11 US-08) not executed with real users                                                                                                        | `reviewer-think-aloud-protocol.md` exists in PR #196; `0` human sessions     | 🟠       | Execute ≥3 think-aloud sessions; record findings                    | Team      |
| C-09 | Process                | No Scrum artifacts (sprint retrospectives, burndown, velocity charts) found in repository                                                                                      | No `docs/sprints/` or similar                                                | 🟡       | If course requires Scrum artifacts, produce sprint history document | Team      |
| C-10 | Process                | `AGENTS.md` template cleanup deferred (D-06)                                                                                                                                   | Noted in roadmap decision log                                                | 🟢       | Minor: cleanup redundant sections                                   | Team      |
| C-11 | Decisions              | D-01 (Python/pytest vs TS/Node scope), D-02 (autoMerge default), D-03 (candidate budget 2 vs 3), D-04 (Desktop Local Orchestrator vs VPS priority) — all pending team approval | Decision log in roadmap                                                      | 🟡       | Formally resolve and document each decision                         | Team Lead |

---

## Section D — Technical Debt

| ID   | Category      | Description                                                                                                              | Evidence                                     | Severity |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | -------- |
| D-01 | Architecture  | 40+ working-tree files in `D:\self-healing-api` main workspace not on any branch visible to CI                           | `git status --short`                         | 🟡       |
| D-02 | Documentation | No dedicated OpenAPI/Swagger API documentation for `server/api/routes/`                                                  | —                                            | 🟢       |
| D-03 | Documentation | Deployment runbook is partial; Docker Compose files removed after desktop pivot                                          | `docs/deploy-vps.md` exists; Compose removed | 🟢       |
| D-04 | Architecture  | `doctors.ts` warnings about partial installations and GitHub App config not surfaced in a monitoring dashboard           | `worker/doctor.ts`                           | 🟢       |
| D-05 | Testing       | No live integration test against a real GitHub App installation with real webhook delivery                               | Mocked in all tests                          | 🟢       |
| D-06 | Performance   | `warmSandboxImage()` on worker boot is a best-effort pre-pull; no verification that the image is current before each job | `worker/index.ts`                            | 🟢       |

---

## Section E — Optional Future Work (Explicitly Deferred)

| ID   | Description                                                  | Decision Source                                                           |
| ---- | ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| E-01 | Python, Go, Rust, Semgrep security engines                   | `docs/heal-mvp-plan.md`, `docs/m3-3-security-healing-integration-plan.md` |
| E-02 | Vercel, Netlify, non-GitHub Actions CD healing               | `docs/heal-mvp-plan.md` §Not in the MVP                                   |
| E-03 | Parallel candidate patches (3 simultaneous attempts)         | `docs/performance.md` "Later"                                             |
| E-04 | Per-repo `.adamant.yml` configuration                        | `docs/tasks.md` "Later", `docs/product.md` "Later"                        |
| E-05 | Live Claude Code & Cursor native workspace sessions          | `docs/native-agent-sessions.md`                                           |
| E-06 | Failure fingerprinting                                       | `docs/performance.md` "Later"                                             |
| E-07 | Repository mirror per-repo (instead of `git fetch` per heal) | `docs/performance.md` "Later"                                             |
| E-08 | Yarn, Python, Go, Rust lockfile scanning (OSV)               | `docs/heal-mvp-plan.md` §Not in the MVP                                   |
| E-09 | CodeQL / Dependabot alert integration                        | `docs/heal-mvp-plan.md` §Not in the MVP                                   |
| E-10 | Timing UI / Live dashboard over heal stage tables            | `docs/performance.md` "Later"                                             |
