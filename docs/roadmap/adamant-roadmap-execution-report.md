# Adamant Next Engineering Roadmap — Master Execution Report

- **Started:** 2026-11-30
- **Initial Baseline (`origin/main`):** `d3530ad0c423436bfd9a7704882c1ce14070421c` (`Merge pull request #188 from vaishcodescape/test/comprehensive-testing-suite`)
- **Current Integrated `origin/main`:** `171e4bad0bca84315af6c0b90745a700415b3548` (incorporates merged PRs `#189` through `#196`)
- **Execution Mode:** Strictly sequential (`PLAN -> IMPLEMENT -> TEST -> AUDIT -> DOCUMENT -> REPORT -> NEXT STORY`)
- **Rule Constraints:** Zero PR auto-merges, zero unapproved DB migrations, zero fabricated stakeholder/LLM/Postgres/Docker evidence, isolated worktrees preserving all pre-existing branches/worktrees/stashes.

---

## 1. Execution Log (Incremental)

### Phase 0 — Post-E6 Baseline Audit (`2026-11-30`)

- Verified `origin/main` at `d3530ad` and confirmed all E6 PRs (`#182`, `#183`, `#184`, `#185`, `#186`, `#187`) plus `#188` are merged and ancestors of `origin/main`, with zero open PRs.
- Confirmed preserved worktrees (`D:\self-healing-api`, `D:\self-healing-api-fix`, `D:\adamant-pr-*`) and `stash@{0}` remain untouched.
- Provisioned clean isolated worktree `D:\adamant-roadmap-p0` (`docs/roadmap-baseline-stakeholder`) with `pnpm install --frozen-lockfile` (`1,118` packages).
- Executed full baseline check matrix locally and reviewed remote CI run `46375236867` on `d3530ad`.
- Authored [next-epics-baseline-audit.md](next-epics-baseline-audit.md) and initialized [adamant-next-roadmap.md](adamant-next-roadmap.md).

### Phase 1 — Stakeholder Validation & Process Kit (`2026-11-30`)

- Completed `US-01`..`US-07` sequentially under `docs/stakeholders/`:
  - [us-01-maintainer-interview-guide.md](../stakeholders/us-01-maintainer-interview-guide.md)
  - [us-02-contributor-interview-guide.md](../stakeholders/us-02-contributor-interview-guide.md)
  - [us-03-github-admin-permission-workshop.md](../stakeholders/us-03-github-admin-permission-workshop.md)
  - [us-04-reviewer-walkthrough-kit.md](../stakeholders/us-04-reviewer-walkthrough-kit.md)
  - [us-05-team-contract-workshop.md](../stakeholders/us-05-team-contract-workshop.md)
  - [us-06-instructor-clarification-brief.md](../stakeholders/us-06-instructor-clarification-brief.md)
  - [us-07-stakeholder-evidence-tracker.md](../stakeholders/us-07-stakeholder-evidence-tracker.md)
- Verified zero fabricated stakeholder responses (`Stakeholder-Validated` remains `0`; provenance separated cleanly across `Document-Analysis`, `Team-Decision`, `Stakeholder-Validated`, and `Pending`).

### Phase 2 — E7 Chaos Engineering & Recovery Resilience (`2026-11-30`)

- Audited 15 durable lifecycle surfaces on `origin/main` (`d3530ad`) and authored `docs/epics/e7/architecture.md` and `docs/epics/e7/e7-final-resilience-report.md` (PR `#190`) inside isolated worktree `D:\adamant-e7` (`feat/e7-chaos-recovery-resilience`).
- Implemented `US-01`..`US-12` strictly sequentially:
  - Created bounded, test-only `FaultInjector` (`server/shared/fault-injection.ts`) failing closed outside test contexts and leaving `NOOP_FAULT_INJECTOR` inert in production.
  - Added optional non-intrusive checkpoint hooks across `server/agent/deps.ts`, `server/agent/deep.ts`, `server/agent/nodes.ts`, and `server/worker/index.ts`.
  - Validated `30 / 30` E7 chaos/resilience tests (`tests/worker/e7-*.test.ts`) plus full `pnpm test` (`2821` pass, `8` OS/Docker skips, `9` Postgres suite skips), `test:nfr` (`9/9`), `test:desktop` (`12/12`), `test:system` (`16/16`), `test:mocha` (`4`), `test:gui` (`6` files / `12` tests), `format:check`, `typecheck`, `lint`, `build`, and `db:generate` (`No schema changes`).

### Phase 3 — E8 Observability & Operational Intelligence (`2026-11-30`)

- Audited `packages/contract`, `server/api/services/run-telemetry.ts`, `server/shared/redact.ts`, `server/api/routes/runs.ts`, `server/worker/`, `packages/desktop-contract`, `apps/desktop/src/main/validate.mts`, and `HealSupervisionPanel`; authored [E8 Architecture](../epics/e8/architecture.md) and [E8 Observability Report](../epics/e8/e8-final-observability-report.md) in isolated worktree `D:\adamant-e8` (`feat/e8-observability-operational-intelligence`).
- Implemented `US-01`..`US-09` strictly sequentially with zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`):
  - Canonical 12-stage lifecycle event schema & `RunObservabilitySummarySchema` (`packages/contract/src/observability.ts`), optional backward-compatible extension on `RunDetailSchema` & `ApiRunDetail`.
  - Pure telemetry aggregation (`server/api/services/run-observability.ts`) covering deterministic timeline ordering (`recorded_event` vs `inferred_state`), worker lease transitions with `redactTelemetryText` token scrubbing, validation pass/fail/skip & `complete`/`partial`/`unknown` completeness parsing, model usage/retries reusing `aggregateRunUsage` (`unavailable` cost preserved), git/PR telemetry, and 11-category failure classification with explicit `uncertain` / `unclassified` flags.
  - Propagated `x-adamant-correlation-id` (`server/shared/correlation.ts`) across API routes, webhooks (`gh-<deliveryId>`), Graphile jobs, `runStore`, worker context, and `PostgresRecorder`.
  - Integrated operational telemetry cards cleanly into `HealSupervisionPanel` (`heal-observability-panel`) + `validate.mts` (`https:` PR link enforcement).
- Verified `32 / 32` E8 tests, `pnpm test:gui` (`7/7` files, `13/13` tests), `pnpm test` (`2,817 / 2,825` pass, `0` fail, `8` Windows host skips), `test:nfr` (`9/9`), `test:desktop` (`12/12`), `test:system` (`16/16`), `test:mocha` (`4`), `format:check`, `typecheck`, `lint`, `build`, and PR `#191` GitHub Actions CI run `46435810828` (`Check` `4m59s`, `Windows desktop and Git` `1m47s`).

### Phase 4 — E9 Repair Quality & Adversarial Evaluation (`2026-11-30`)

- Audited `server/eval/{datasets,metrics,runner,report}.ts`, `server/agent/patch-policy.ts`, and `server/shared/diff.ts`; authored [E9 Architecture](../epics/e9/architecture.md) and [E9 Final Evaluation Report](../epics/e9/e9-final-evaluation-report.md) inside isolated worktree `D:\adamant-e9` (`feat/e9-repair-quality-adversarial-eval`).
- Implemented `US-01`..`US-10` strictly sequentially with zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`):
  - Schema-validated 15-fixture corpus (`8` non-adversarial, `7` adversarial) in `server/eval/quality-dataset.ts` with `D-03` repair budgets and held-out hidden tests isolated from agent-visible logs (`US-01`..`US-02`).
  - Shared `server/eval/runner.ts` subprocess helpers + `server/eval/quality-runner.ts` covering `evaluateBaselineReproduction` (`100.0%`, `15/15`), post-apply `heldOutFiles` oracles, unrelated regression & `summarizePatch` minimality enforcement, and adversarial blocks against `test.skip`, test deletion, CI/package script tamper, `tsconfig` weakening, `.npmrc` hijack, path traversal, secrets, and prompt injection (`US-03`..`US-06`).
  - Implemented `computeRefusalAccuracyMetrics` (`FAR = 0.00%`, `FRR = 0.00%`, `exactOutcomeAccuracy = 100.00%`), `computeEfficiencyMetrics` (`avgAttempts = 1.33`, `p50/p95 = 1045.36ms / 2254.33ms`, `costStatus = 'unavailable'`), `compareEvaluationConfigs` (`D-03 Strict maxAttempts=2` vs single-shot vs default vs permissive ablation), and honest Markdown/JSON report keeping `liveLlmEvaluation.status = 'not_measured'` (`US-07`..`US-10`).
- Resolved Linux CI event-loop drain bug on `q-flaky-timeout-harness` (switched empty `new Promise(() => {})` to active `setTimeout(resolve, 120_000)` handle and recorded real `baselineTimedOut`).
- Verified `22 / 22` `tests/eval/*.test.ts` across `12` suites (`0` failed, `0` skipped), `format:check`, `typecheck`, `lint`, `build`, and PR `#192` GitHub Actions CI run `46458212216` (`Check` `5m0s`, `Windows desktop and Git` `1m39s`), subsequently merged into `main` at `ce31c8c`.

### Phase 5 — E10 GitHub App Security & Permission Hardening (`2026-11-30`)

- Audited GitHub App permissions, token handling, webhooks, multi-tenant route visibility, worker git mirrors, outbound URL fetch paths, redaction sinks, agent context readers, Docker sandbox arguments, and rate limiters; authored `docs/epics/e10/security-threat-model.md`, `docs/epics/e10/model-context-privacy.md`, and `docs/epics/e10/e10-final-security-report.md` (PR `#195`) inside isolated worktree `D:\adamant-e10` (`feat/e10-github-app-security-hardening`).
- Implemented `US-01`..`US-11` strictly sequentially with zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`):
  - Enforced least-privilege GitHub App permission audit (`doctor.ts`) and scoped `InstallationTokenScope` (`github.ts`), plus automatic `HTTP 401` token cache eviction and installation ID guards (`US-01`..`US-02`).
  - Hardened webhook delivery/event header validation, SHA & safe HTTPS metadata scrubbing (`webhooks/github.ts`, `webhookService.ts`), suspended-installation local mutation boundaries (`runStore.ts`), collision-safe worker mirror hashing (`git.ts`), and SSRF/private-IP/metadata blocking (`url-safety.ts`) (`US-03`..`US-06`).
  - Expanded redaction across `redact.ts`, `GitCommandError`, `toAuditEvent`, and `databaseErrors.ts`; excluded secret-bearing files from agent repository tools (`sensitive-paths.ts`); hardened Docker sandbox network/user/env checks (`docker-sandbox.ts`); and added bounded per-(user, repo) scan throttling and resume rate limits keeping stop/cancel unblocked (`US-07`..`US-11`).
- Merged updated `origin/main` (`55719cf`) cleanly into `feat/e10-github-app-security-hardening` (`bb1226e`), verified `29 / 29` E10 tests (and `123 / 123` post-merge targeted tests + `2,820 / 2,828` pre-merge full Vitest/Node suite + full static/build checks), and verified GitHub Actions CI run `46471328494` (`Check` `3m44s`, `Windows desktop and Git` `1m26s`, `mergeStateStatus: CLEAN`) on open PR `#195`.

### Phase 6 — E11 Repair Reviewer Experience (`2026-12-01`)

- Audited `server/agent/pr.ts`, `HealSurface`, `HealSupervisionPanel`, `HealChangesPane`, `HealSandboxPane`, and `HealPullRequestPane` on updated `origin/main` (`55719cf`); authored `docs/epics/e11/architecture.md`, `docs/epics/e11/reviewer-think-aloud-protocol.md`, and `docs/epics/e11/e11-final-reviewer-experience-report.md` (PR `#196`) inside isolated worktree `D:\adamant-e11` (`feat/e11-reviewer-experience`).
- Implemented `US-01`..`US-08` strictly sequentially with zero schema migrations (`db:generate`: `No schema changes, nothing to migrate`) and zero auto-merge additions (`D-02`):
  - Built unified `buildReviewPacket()`, `buildCorrelatedAttempts()`, and `summarizeReviewPatch()` (`apps/desktop/src/renderer/lib/heals/review-packet.ts`) plus additive `buildPrReviewPacketSummary()` in `server/agent/pr.ts` (`US-01`).
  - Added `<HealReviewPacketView />`, `<HealValidationCountsStrip />`, and `<HealLimitationsBanner />` (`heal-review-packet.tsx`), file-jump navigation & protected-path alerts inside `HealChangesPane`, validation + correlated attempt history inside `HealSandboxPane`, and active warning disclosure inside `ConfirmDestructiveDialog` on `Approve & Merge` inside `HealSupervisionPanel` (`US-02`..`US-07`).
  - Added automated 7-stage walkthrough & `axe-core` WCAG 2.1 Level A/AA test suite (`e11-us08-usability-a11y.test.tsx`), tuned `tests/vitest.config.ts` (`maxWorkers: 4`, `testTimeout: 15_000`) + `tests/gui/setup.ts` (`asyncUtilTimeout: 4_000`), verified `37 / 37` GUI tests (`15/15` files), `12 / 12` `test:desktop`, `4` `test:mocha`, `16 / 16` `test:system`, `9 / 9` `test:nfr`, `2,846 / 2,854` `pnpm test` (`8` Windows skips), `format:check`, `typecheck`, `lint`, `build`, and passed GitHub Actions CI run `46484897511` (`Check` `5m13s`, `Windows desktop and Git` `1m27s`, `mergeStateStatus: CLEAN`) on open PR `#196`.

### Phase 7 — Final Cross-Epic Audit & Master Ledger Integration (`2026-12-01`)

- Fast-forward merged `origin/main` (`55719cf`) into `docs/roadmap-ledger-final-audit`, verified exact live status across PRs `#188`..`#196`, authored [Final Cross-Epic Audit](adamant-next-roadmap-final-audit.md), and prepared the final scoped Ledger PR against `main`.

### Post-Audit Integration (`2026-12-01`)

- The maintainer reviewed `#190`, `#195`, and `#196` together and found that E7's `US-08` test built its GitHub client on an `http://127.0.0.1` API base, which E10's outbound URL validation rejects. Commit `9e6b274` on `#190` routes a public `https` API base to the local stub server, leaving E10's validation unchanged.
- Verified the combined branch (`main` + `#190` + `#195` + `#196`) locally on macOS: `pnpm test` `2,910/2,913` (`0` fail, `3` skips), `test:gui` `37/37` (`15/15` files), `test:desktop`, `test:mocha`, `test:system`, `test:nfr`, `build`, and `db:generate` (`No schema changes`).
- Merged `#195` (`d382646`) and `#196` (`a796662`), merged the new `main` into `#190` (`b94ef6a`, CI Run `46661011018`), then merged `#190` (`171e4ba`).

---

## 2. Findings Register

| Finding ID | Source        | Severity | Area                    | Description                                                                                                                                                                                | Status                 | Resolution / Reference                                       |
| :--------- | :------------ | :------- | :---------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------- | :----------------------------------------------------------- |
| `BL-F01`   | Phase 0 Audit | Medium   | Process / Governance    | `.github/pull_request_template.md` references `AGENTS.md`, which is absent from `origin/main`.                                                                                             | `Open (Decision D-06)` | Documented in `next-epics-baseline-audit.md`                 |
| `BL-F02`   | Phase 0 Audit | High     | Product / MVP Alignment | Foundation mandates `"No MVP automatic merging"`; `server/worker/runs.ts` (`L171-176`) still documents default `autoMerge` when an org repo or unsigned-in owner lacks overrides.          | `Open (Decision D-02)` | Flagged for Phase 1 US-06 & E10 hardening                    |
| `BL-F03`   | Phase 0 Audit | High     | Language Scope          | Foundation specifies Python/pytest repos (`<= 3 files / 150 lines`); implemented codebase & docs target TypeScript/Node.js (`node --test`, `tsc`, `vitest`) with Python deferred.          | `Open (Decision D-01)` | Flagged for Phase 1 US-06 instructor/team brief & E9 scoping |
| `BL-F04`   | Phase 0 Audit | Medium   | Budget Alignment        | Foundation cites _"At most two patch candidates per run"_; `server/agent/deep.ts` defaults to `tries ?? 3`.                                                                                | `Open (Decision D-03)` | Flagged for Phase 1 & E9 configuration comparison            |
| `BL-F05`   | Phase 0 Audit | Medium   | Historical Docs Drift   | `docs/tech-stack.md`, `docs/glossary.md`, `docs/mid-eval-backend-plan.md` reference `@adamant/cli` and mid-eval auto-merge, though `packages/cli` does not exist in `pnpm-workspace.yaml`. | `Open`                 | Documented accurately in baseline audit                      |

---

## 3. Risk Register

| Risk ID | Category             | Description                                                                                      | Likelihood | Impact | Mitigation                                                                                                          |
| :------ | :------------------- | :----------------------------------------------------------------------------------------------- | :--------- | :----- | :------------------------------------------------------------------------------------------------------------------ |
| `SR-01` | Scope                | Python/pytest Foundation constraint vs TypeScript/Node.js codebase mismatch                      | High       | High   | Clarify via Phase 1 US-06; do not silently implement arbitrary Python execution without explicit approval           |
| `SR-02` | Security / Policy    | `autoMerge` default fallback in `server/worker/runs.ts` conflicts with HITL-only MVP expectation | Medium     | High   | Audit in E10 US-04 / US-07 / US-10; keep new flows strictly `awaiting_hitl`                                         |
| `SR-03` | Candidate Limit      | Retry budget (`2` vs `3`) divergence                                                             | Low        | Medium | Keep retries strictly bounded (`<= 3`); benchmark `2` vs `3` in E9                                                  |
| `SR-04` | Environment          | Local Windows host lacks live Postgres (`ADAMANT_TEST_DATABASE_URL`) and Linux Docker            | High       | Medium | Verify locally executed suites transparently and rely on `ubuntu-latest` GitHub Actions CI for Postgres 16 + Docker |
| `SR-05` | Evaluation Integrity | No live LLM key / quota in offline CI runs                                                       | High       | Low    | Strictly report `liveLlmEvaluation.status = 'not_measured'` whenever live LLM runs are absent                       |

---

## 4. Verification Ledger

| Check Date   | Scope / Branch                             | Environment                                                            | Command                                                                                                                                            | Result                  | Exact Details / Skips                                                                                                                                    |
| :----------- | :----------------------------------------- | :--------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm format:check`                                                                                                                                | `Passed`                | Exit `0`                                                                                                                                                 |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm typecheck`                                                                                                                                   | `Passed`                | Exit `0`                                                                                                                                                 |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm lint`                                                                                                                                        | `Passed`                | Exit `0`                                                                                                                                                 |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm build`                                                                                                                                       | `Passed`                | Exit `0`                                                                                                                                                 |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `DATABASE_URL=postgres://unused pnpm --filter @adamant/server db:generate`                                                                         | `Passed`                | `No schema changes, nothing to migrate`                                                                                                                  |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test:desktop`                                                                                                                                | `Passed`                | `12/12` pass, `0` fail, `0` skip                                                                                                                         |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test:mocha`                                                                                                                                  | `Passed`                | `4` passing                                                                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test:system`                                                                                                                                 | `Passed`                | `16/16` pass                                                                                                                                             |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test:nfr`                                                                                                                                    | `Passed`                | `9/9` pass                                                                                                                                               |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test:gui`                                                                                                                                    | `Passed`                | `6` files / `12` tests pass                                                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`)         | Windows local (`D:\adamant-roadmap-p0`)                                | `pnpm test`                                                                                                                                        | `Passed (OS/Env Skips)` | `2791` pass, `0` fail, `8` test skips (POSIX/symlink/Docker) + `7` Postgres suite skips                                                                  |
| `2026-11-30` | Baseline PR `#188` (`d3530ad`)             | GitHub Actions (`ubuntu-latest` + `windows-latest`)                    | `gh pr checks 188` (Run `46375236867`)                                                                                                             | `Passed`                | `Check` (`3m51s`, incl. Postgres 16 + Docker `test:docker` `7/7`), `Windows desktop and Git` (`1m3s`)                                                    |
| `2026-12-01` | E7 PR `#190` (`0d595d1`)                   | Windows local (`D:\adamant-e7`) + GitHub Actions Run `46489633595`     | `pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `db:generate`, `pnpm test` + CI                                                  | `Passed`                | `30/30` E7, `2,874/2,882` full (`8` Win skips), CI `Check` (`4m27s` incl. live Postgres+Docker) & `Win` (`1m35s`)                                        |
| `2026-11-30` | E10 PR `#195` (`bb1226e`)                  | Windows local + GitHub Actions Run `46471328494`                       | `node --test e10-*.test.ts`, `pnpm test` (pre-merge), post-merge `123/123` + CI                                                                    | `Passed`                | `29/29` E10, `2,820/2,828` full (`8` Win skips), post-merge `123/123` + CI `Check` (`3m44s`) & `Windows desktop and Git` (`1m26s`)                       |
| `2026-12-01` | E11 PR `#196` (`5090947`)                  | Windows local (`D:\adamant-e11`) + GitHub Actions Run `46484897511`    | `test:gui`, `test:desktop`, `test:mocha`, `test:system`, `test:nfr`, `pnpm test`, `format:check`, `typecheck`, `lint`, `build`, `db:generate` + CI | `Passed`                | `37/37` GUI (`15/15`), `12/12` desktop, `4` mocha, `16/16` system, `9/9` nfr, `2,846/2,854` node (`8` Win skips), CI `Check` (`5m13s`) & `Win` (`1m27s`) |
| `2026-12-01` | Combined `main` + `#190` + `#195` + `#196` | macOS local + GitHub Actions Run `46661011018` (`#190` head `b94ef6a`) | `pnpm test`, `test:gui`, `test:desktop`, `test:mocha`, `test:system`, `test:nfr`, `build`, `db:generate` + CI                                      | `Passed`                | `2,910/2,913` node (`0` fail, `3` skips), `37/37` GUI (`15/15`), `No schema changes`                                                                     |

---

## 5. PR Register

| PR #   | Branch                                           | Base   | Title / Scope                                                          | Head SHA   | CI Status                                                                                                                                                 | Merge Status                        |
| :----- | :----------------------------------------------- | :----- | :--------------------------------------------------------------------- | :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- |
| `#189` | `docs/roadmap-baseline-stakeholder`              | `main` | `Add post-E6 baseline audit and Phase 1 stakeholder docs`              | `16be2ac`  | **Pass** (Run `46419235747`: `Check` `4m39s`, `Windows desktop and Git` `1m45s`)                                                                          | **Merged** (`2026-11-30T16:26:14Z`) |
| `#190` | `feat/e7-chaos-recovery-resilience`              | `main` | `Add E7 deterministic fault injection and resilience tests`            | `b94ef6a`  | **Pass** (Run `46489633595` on `0d595d1`; final head Run `46661011018` after the `9e6b274` E10-compatibility test fix; resolved `d218269` merge conflict) | **Merged** (`2026-12-01T13:58:35Z`) |
| `#191` | `feat/e8-observability-operational-intelligence` | `main` | `Add E8 observability pipeline, correlation tracing, and dashboard`    | `f66395c`  | **Pass** (Run `46435810828`: `Check` `4m59s` incl. live Postgres+Docker, `Windows desktop and Git` `1m47s`)                                               | **Merged** (`2026-11-30T16:31:12Z`) |
| `#192` | `feat/e9-repair-quality-adversarial-eval`        | `main` | `Add E9 repair quality and adversarial evaluation framework`           | `a1f84ae`  | **Pass** (Run `46458212216`: `Check` `5m0s` incl. live Postgres+Docker, `Windows desktop and Git` `1m39s`)                                                | **Merged** (`2026-11-30T16:26:27Z`) |
| `#193` | `fix/heal-scan-agent-gates`                      | `main` | `Fix heal settlement, scans, and desktop agent gates`                  | `df39211`  | **Pass** (Run `46458660301`: `Check`, `Windows desktop and Git`)                                                                                          | **Merged** (`2026-11-30T16:12:06Z`) |
| `#194` | `fix/oracle-crashed-app-race`                    | `main` | `Treat a crashed candidate as inconclusive in the patch oracle`        | `fc095b8`  | **Pass** (Run `46461000310`: `Check`, `Windows desktop and Git`)                                                                                          | **Merged** (`2026-11-30T16:26:10Z`) |
| `#195` | `feat/e10-github-app-security-hardening`         | `main` | `Add E10 GitHub App and platform security hardening`                   | `bb1226e`  | **Pass** (Run `46471328494`: `Check` `3m44s`, `Windows desktop and Git` `1m26s`, `CLEAN`)                                                                 | **Merged** (`2026-12-01T13:51:55Z`) |
| `#196` | `feat/e11-reviewer-experience`                   | `main` | `Add E11 repair reviewer packet, validation view, and usability tests` | `5090947`  | **Pass** (Run `46484897511`: `Check` `5m13s`, `Windows desktop and Git` `1m27s`, `CLEAN`)                                                                 | **Merged** (`2026-12-01T13:52:09Z`) |
| `#197` | `docs/roadmap-ledger-final-audit`                | `main` | `Add Phase 7 cross-epic audit and update roadmap ledger through E11`   | `5ea672f`+ | Initial head `5ea672f` **Pass** (Run `46487039481`: `Check` `5m12s`, `Windows desktop and Git` `1m20s`)                                                   | This PR                             |

---

## 6. Decisions Log

| ID     | Decision Summary                                                                     | Status                                    | Impact                                                |
| :----- | :----------------------------------------------------------------------------------- | :---------------------------------------- | :---------------------------------------------------- |
| `D-01` | Resolve Python/pytest vs TypeScript/Node.js supported runtime alignment              | `Pending Team & Instructor Approval`      | Affects E9 fixture breadth & stakeholder expectations |
| `D-02` | Confirm strict removal/disablement of `autoMerge` fallback (`server/worker/runs.ts`) | `Pending Team Approval`                   | Affects E10 US-04 / reviewer policy                   |
| `D-03` | Align max candidate budget (`2` vs `3` attempts)                                     | `Pending Team Approval`                   | Affects agent config & E9 comparisons                 |
| `D-04` | Desktop Local Orchestrator vs Hosted VPS priority boundaries                         | `Pending Team & Instructor Clarification` | Affects E8/E11 UX scope                               |
| `D-05` | Maintain zero schema migrations unless explicitly approved                           | `Active Constraint`                       | Enforces additive JSONB/audit telemetry               |
| `D-06` | Restore or remove `AGENTS.md` reference in `.github/pull_request_template.md`        | `Pending Team Decision`                   | Governance alignment                                  |

---

## 7. Scope Changes & Deferred Work

- **Scope Changes:** None approved beyond `origin/main` (`d3530ad`).
- **Deferred Work:** Python / Go / Rust / Semgrep repair engines remain explicitly deferred (`docs/heal-mvp-plan.md`, `docs/m3-3-security-healing-integration-plan.md`); live Claude Code & Cursor native workspace session adapters remain registered design contracts (`docs/native-agent-sessions.md`); human stakeholder interviews, workshops, instructor clarifications, and think-aloud usability tests remain pending execution by humans.
