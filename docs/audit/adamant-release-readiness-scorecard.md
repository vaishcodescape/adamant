# Adamant — Release Readiness Scorecard

- **Audit Date:** `2026-12-01`
- **Repository HEAD:** `origin/main` @ `55719cfd` + open PRs `#190`, `#195`, `#196`, `#197` (scored at audit time)
- **Scoring:** ✅ Ready (5) | 🟡 Partially Ready (3) | ⚠️ Not Ready (1) | ❌ Blocked (0)

> **Integration update (`2026-12-01`, after this audit):** `#195` (`d382646`), `#196` (`a796662`), `#190` (`171e4ba`), and `#197` (`82eec12`) have since merged into `main`. `#190` merged after commit `9e6b274`, which moved its E7 `US-08` GitHub outage test from an `http://127.0.0.1` API base to an `https` one, because E10 (`#195`) rejects non-`https` API URLs. Merge states below are updated; all other evidence is as audited.

---

## Scorecard Summary

| #         | Category                    | Score  | Max    | %       |
| --------- | --------------------------- | ------ | ------ | ------- |
| 1         | Core Functionality          | 5      | 5      | 100%    |
| 2         | Test Coverage               | 5      | 5      | 100%    |
| 3         | CI / CD Pipeline            | 5      | 5      | 100%    |
| 4         | Security                    | 3      | 5      | 60%     |
| 5         | Observability & Evaluation  | 4      | 5      | 80%     |
| 6         | Database & Schema Integrity | 5      | 5      | 100%    |
| 7         | API & Contract Stability    | 5      | 5      | 100%    |
| 8         | Documentation               | 4      | 5      | 80%     |
| 9         | Reviewer Experience (UX)    | 4      | 5      | 80%     |
| 10        | Stakeholder Validation      | 1      | 5      | 20%     |
| 11        | Performance                 | 4      | 5      | 80%     |
| 12        | PR Integration Readiness    | 3      | 5      | 60%     |
| 13        | Accessibility               | 5      | 5      | 100%    |
| 14        | Academic Process            | 2      | 5      | 40%     |
| 15        | Deferred Scope Clarity      | 5      | 5      | 100%    |
| **Total** |                             | **60** | **75** | **80%** |

---

## 1. Core Functionality — ✅ 5/5

**Evidence:**

- Full repair pipeline operational: webhook → `webhookService` → `enqueueGraphStep` → `graphile-worker` → `compileDeepHealGraph` → sandbox → PR open → merge/HITL
- All 4 run kinds (`ci`, `cd`, `security`, `conflict`) implemented and tested
- CWE-22 oracle + OSV lockfile scanning operational
- HITL gate working (CD and security runs always await review)
- Merge gate: only own PR, only after sandbox pass, only if base hasn't moved

**Gaps:** M3-3 Phase B+D (CWE-22 live healing trigger not wired from production `security_scan` worker)

---

## 2. Test Coverage — ✅ 5/5

**Evidence:**

- **~2,854 tests** passing on ubuntu-latest CI (CI Run `46484897511`)
- **37/37 GUI tests** passing (Vitest jsdom)
- **16/16 system tests**, **9/9 NFR tests**, **4 Mocha tests** passing
- **Docker oracle** tests: CI only (ubuntu-latest); `tests/security/patch-oracle-docker.test.ts`
- Coverage categories: unit, integration, E2E, GUI, system, NFR, accessibility, adversarial, mutation-equivalent
- 8 known OS/Docker skips on Windows (correctly handled)
- 1 known flaky test (`auth-db.test.ts:687`) — pre-existing, retried

---

## 3. CI / CD Pipeline — ✅ 5/5

**Evidence:**

- Two-job CI: `Check` (ubuntu-latest, live Postgres 16, Docker) + `Windows desktop and Git`
- Checks: install, test, typecheck, lint, format, build, `db:generate` drift check, Docker smoke test
- All 4 PRs open at audit time: CI `CLEAN` and `SUCCESS` on latest runs (all since merged)
- Concurrency groups with `cancel-in-progress: true` (no stale runs)
- No secrets in CI environment for PR builds (permissions: `contents: read` only)

---

## 4. Security — 🟡 3/5

**Evidence supporting partial score:**

- ✅ Patch policy comprehensive enforcement
- ✅ Secret masking on all logs/bodies
- ✅ SecureGitClient allowlist and branch restrictions
- ✅ PKCE OAuth, hashed session tokens, sliding expiry
- ✅ Row-level visibility isolation

**Gaps reducing score:**

- 🟠 SEC-01: npm/pnpm registry not allowlisted during sandbox install
- 🟠 SEC-02: Instance metadata protection manual only
- 🟡 SEC-03: No explicit Docker memory/CPU/PID limits
- ⚠️ M3-3 Phases B+D: CWE-22 scanner not wired from production worker

---

## 5. Observability & Evaluation — 🟡 4/5

**Evidence:**

- ✅ `aggregateRunUsage()`: model usage, requests, tokens, duration from audit events
- ✅ `buildEvidenceSummary()`: uncertainty flags, limitation declarations
- ✅ `deriveWorkerLease()`: lease state, recovery count, heartbeat
- ✅ Triage, policy, and E2E Git benchmarks (deterministic, offline)
- ✅ `scripts/heal-timings.mjs` for per-run stage timing analysis
- ✅ Cost correctly declared as `'unavailable'` (no fabrication)

**Gap:** Live LLM API pass@k not measured (`status: 'not_measured'` correctly declared)

---

## 6. Database & Schema Integrity — ✅ 5/5

**Evidence:**

- 26 migrations (`0000`–`0025`), all applied
- `db:generate` drift check in CI: `No schema changes` verified across E7–E11
- Zero schema migration constraint (D-05) honored throughout all epics
- Schema covers all domains: runs, sandbox, audit, hitl, security, auth, provider, orchestrator

---

## 7. API & Contract Stability — ✅ 5/5

**Evidence:**

- `packages/contract/` and `packages/desktop-contract/` share Zod-validated schemas across server, desktop, and tests
- `@adamant/contract` consumed by `server/`, `apps/desktop/`, `tests/`
- `tests/contract.test.ts` verifies contract parsing
- Routes stable since E6 merge; no breaking changes in E7–E11

---

## 8. Documentation — 🟡 4/5

**Evidence supporting partial score:**

- ✅ `README.md`: comprehensive, screenshots, arch diagram, setup
- ✅ `CONTRIBUTING.md`, `docs/backend-architecture.md`, `docs/database.md`
- ✅ 7 stakeholder guides, roadmap docs, epic architecture docs
- ✅ `docs/glossary.md`, `docs/performance.md`, `docs/tasks.md`

**Gap:** No OpenAPI/Swagger spec for `server/api/routes/`; deployment runbook partial (Docker Compose removed after desktop pivot)

---

## 9. Reviewer Experience (UX) — 🟡 4/5

**Evidence:**

- ✅ `HealReviewPacketView` with provenance labels
- ✅ `HealChangesPane` patch summary bar + protected-path flags
- ✅ `HealLimitationsBanner` surfacing all uncertainty categories
- ✅ HITL confirmation modal with active warning acknowledgment
- ✅ `HealSupervisionPanel` unified review entry point
- ✅ `axe-core` WCAG 2.1 A/AA: `0` violations (automated)

**Gap:** No real human think-aloud usability sessions executed (E11 US-08 pending)

---

## 10. Stakeholder Validation — ⚠️ 1/5

**Evidence:**

- ✅ All 7 stakeholder guides and interview kits created and merged (#189)
- ✅ Reviewer walkthrough kit and team contract workshop prepared
- ✅ Evidence tracker template created

**Critical gaps (all require human execution):**

- ❌ 0 maintainer interviews (US-01)
- ❌ 0 contributor interviews (US-02)
- ❌ 0 admin permission workshops (US-03)
- ❌ 0 reviewer walkthroughs (US-04)
- ❌ 0 team contract sessions (US-05)
- ❌ Instructor clarification brief not submitted (US-06)
- ❌ Evidence tracker empty (US-07)
- ❌ 0 usability think-aloud sessions (E11 US-08)

**Score of 1/5 reflects that preparation is complete but zero human engagement has occurred.**

---

## 11. Performance — 🟡 4/5

**Evidence:**

- ✅ Focus tests first during repair loop (reduces sandbox time)
- ✅ Logs parsed in code before model (not raw dump to model)
- ✅ Installation token reuse from in-memory cache
- ✅ Branch pushed once after sandbox pass
- ✅ Parallel waits: checkout and log download overlap in `retrieveNode`
- ✅ Per-repository package cache (`/adamant-cache`)
- ✅ Sandbox image pre-warmed at worker boot

**Gap:** No live performance timing data in this audit (would require running `scripts/heal-timings.mjs` against a live hosted API with real heals). Targets (`< 1s` job pickup, `< 3 min` verified fix) are defined but not measured in this audit.

---

## 12. PR Integration Readiness — 🟡 3/5

**Evidence:**

- ✅ All 4 open PRs: `mergeStateStatus: CLEAN`, CI passing, no conflicts
- ✅ Merge order identified: `#190` → `#195` → `#196` → `#197`
- ✅ Each PR independently reviewable
- ✅ Update: all 4 PRs merged on `2026-12-01` (`#195` → `#196` → `#190` → `#197`; `#190` needed a test fix to pass alongside `#195`)

**Gap (at audit time):** PRs `#190`, `#195`, `#196`, `#197` await maintainer review and merge (since resolved). Working tree in main workspace has 40+ untracked/unstaged files from earlier work not on any active branch.

---

## 13. Accessibility — ✅ 5/5

**Evidence:**

- `axe-core` WCAG 2.1 Level A and AA automated checks: `0` violations
- `37/37` GUI tests including accessibility pass
- Tested via `tests/electron/renderer/e11-us08-usability-a11y.test.tsx`

---

## 14. Academic Process — ⚠️ 2/5

**Evidence:**

- ✅ Team roles defined (`docs/tasks.md` R1–R10 column)
- ✅ PR review workflow documented (`CONTRIBUTING.md`)
- ✅ Contributor attribution in README and git history
- ✅ `adamant-protocols.json` ruleset documented

**Gaps:**

- ❌ No Scrum artifacts found (sprint plans, retrospectives, burndown)
- ❌ No issue tracking evidence in this audit
- ❌ All stakeholder sessions unexecuted (affects academic process grade)

---

## 15. Deferred Scope Clarity — ✅ 5/5

**Evidence:**

- ✅ All deferred items explicitly documented: Python/Go/Rust engines, Vercel CD, Yarn/pip lockfiles, CodeQL, parallel candidates, per-repo `.adamant.yml`, Live LLM pass@k
- ✅ Decision log maintained (`D-01`–`D-06`)
- ✅ `docs/heal-mvp-plan.md` §Not in the MVP section
- ✅ `docs/m3-3-security-healing-integration-plan.md` §12 Known Limitations
- ✅ `eval/runner.ts` explicitly labels `liveLlmEvaluation.status: 'not_measured'`
- ✅ No false claims made in any documentation or PR description

---

## Overall Assessment

**Score: 60/75 (80%)**

**Ready for submission** as a course project with the following caveats:

1. ~~Merge PRs `#190`, `#195`, `#196`, `#197` before final submission.~~ Done `2026-12-01`.
2. Execute minimum viable stakeholder sessions (at least 1 maintainer interview, 1 contributor interview, 3 usability think-alouds, instructor brief submission).
3. The M3-3 CWE-22 live healing trigger (Phases B+D) is an important planned feature that is not yet implemented — this should be clearly documented in the submission.
4. If Scrum artifacts are required by the course, produce a sprint history document.
