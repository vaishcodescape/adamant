# Adamant Next Engineering Roadmap — Master Tracker

- **Last Updated:** 2026-11-30
- **Baseline Commit (`origin/main`):** `d3530ad0c423436bfd9a7704882c1ce14070421c`
- **Master Audit:** [Baseline Audit](next-epics-baseline-audit.md)
- **Master Execution Report:** [Execution Report](adamant-roadmap-execution-report.md)

---

## Status Legend

- `Done (Docs/Audit)` — Audited or prepared locally; awaiting PR/CI or stakeholder execution where noted
- `In Progress` — Active single story under `PLAN -> IMPLEMENT -> TEST -> AUDIT -> DOCUMENT -> REPORT`
- `Pending` — Not yet started (strict sequential order enforced)
- `Blocked / Decision Needed` — Halted pending scope/environment/approval decision

---

## Phase 0 — Post-E6 Baseline Audit

| Epic / Phase | Story / Item                                          | Status              | Dependencies              | PR                   | Tests & Static Checks                                                                                                                                                                                                       | Acceptance Criteria                          | Verification                              | Limitations / Decisions / Risks                                                                                       |
| :----------- | :---------------------------------------------------- | :------------------ | :------------------------ | :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------- | :---------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| Phase 0      | Baseline Repository, E6 Integration & Technical Audit | `Done (Docs/Audit)` | `origin/main` @ `d3530ad` | Pending Phase 0+1 PR | `format:check`, `typecheck`, `lint`, `build`, `db:generate`, `test:desktop`, `test:mocha`, `test:system`, `test:nfr`, `test:gui`, `pnpm test` (`2791` pass / `8` OS+Docker skips + `7` Postgres suite skips); CI #188 green | 11 audit steps & 10 report sections complete | Verified locally & via `gh pr checks 188` | Postgres/Docker unavailable on local Windows (`ubuntu-latest` CI verifies both); `D-01..D-06` & `SR-01..SR-05` logged |

---

## Phase 1 — Stakeholder Validation & Project Process (`US-01`..`US-07`)

| Epic    | Story                                           | Status            | Dependencies | PR                   | Tests & Checks                   | Acceptance Criteria                                                                                                                                                                      | Verification      | Limitations / Decisions / Risks              |
| :------ | :---------------------------------------------- | :---------------- | :----------- | :------------------- | :------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------- | :------------------------------------------- |
| Phase 1 | `US-01` Maintainer interview preparation        | `Done (Prepared)` | Phase 0      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | Semi-structured guide covering 9 areas + interview record template ([us-01](../stakeholders/us-01-maintainer-interview-guide.md))                                                        | Verified artifact | Live interviews `Pending` (zero fabrication) |
| Phase 1 | `US-02` Contributor interview preparation       | `Done (Prepared)` | `US-01`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | Scenarios & questions across 7 contributor concerns ([us-02](../stakeholders/us-02-contributor-interview-guide.md))                                                                      | Verified artifact | Live interviews `Pending`                    |
| Phase 1 | `US-03` GitHub admin permission workshop prep   | `Done (Prepared)` | `US-02`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | 7 permission cards grounded in `doctor.ts` + least-privilege record ([us-03](../stakeholders/us-03-github-admin-permission-workshop.md))                                                 | Verified artifact | Workshop execution `Pending`                 |
| Phase 1 | `US-04` Reviewer prototype walkthrough prep     | `Done (Prepared)` | `US-03`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | 7-stage walkthrough covering baseline, diff, validation, attempts, security, limitations, decision ([us-04](../stakeholders/us-04-reviewer-walkthrough-kit.md))                          | Verified artifact | Human walkthrough `Pending`                  |
| Phase 1 | `US-05` Ten-student team contract workshop prep | `Done (Prepared)` | `US-04`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | Facilitated agenda, 10 sections & `R01–R10` roster ([us-05](../stakeholders/us-05-team-contract-workshop.md))                                                                            | Verified artifact | Team ratification `Pending`                  |
| Phase 1 | `US-06` Instructor clarification preparation    | `Done (Prepared)` | `US-05`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | Brief covering desktop delivery, language breadth (`D-01`), security scope (`D-02`, `D-03`), artifacts (`D-06`), eval ([us-06](../stakeholders/us-06-instructor-clarification-brief.md)) | Verified artifact | Instructor answers `Pending`                 |
| Phase 1 | `US-07` Stakeholder evidence tracker            | `Done (Prepared)` | `US-06`      | Planned Phase 0+1 PR | Docs format/lint/typecheck/build | PII-safe evidence schema & 4-tier provenance traceability matrix ([us-07](../stakeholders/us-07-stakeholder-evidence-tracker.md))                                                        | Verified artifact | `Stakeholder-Validated` count: `0`           |

---

## Phase 2 — E7: Chaos Engineering & Recovery Resilience (`US-01`..`US-12`)

| Epic | Story                                             | Status    | Dependencies | PR      | Tests                      | Acceptance Criteria                                                                                               | Verification | Limitations / Decisions / Risks                           |
| :--- | :------------------------------------------------ | :-------- | :----------- | :------ | :------------------------- | :---------------------------------------------------------------------------------------------------------------- | :----------- | :-------------------------------------------------------- |
| E7   | Arch (`docs/epics/e7/architecture.md`)            | `Pending` | Phase 1      | Planned | Arch review                | Inspect durable lifecycle, fencing, sandbox, git, GitHub, cancellation, Postgres, webhook, idempotency            | Planned      | Must remain zero DB migration & test-only fault injection |
| E7   | `US-01` Deterministic fault injection framework   | `Pending` | E7 Arch      | Planned | Fault-injection unit tests | Test-only activation, deterministic triggers, registered checkpoints, no prod behavior change, observable records | Planned      | `D-05` zero migration                                     |
| E7   | `US-02` Job creation & coordinator crash recovery | `Pending` | `US-01`      | Planned | Coordinator fault tests    | Durable consistency, no silent loss, deterministic recovery, no false success                                     | Planned      | Local Postgres skipped unless CI runs                     |
| E7   | `US-03` Patch generation interruption             | `Pending` | `US-02`      | Planned | Generation fault tests     | Truthful state, bounded retries, no stale candidate falsely accepted                                              | Planned      | —                                                         |
| E7   | `US-04` Validation interruption                   | `Pending` | `US-03`      | Planned | Validation fault tests     | Interrupted validation not marked passing, partial results untrusted, deterministic retry/fail                    | Planned      | —                                                         |
| E7   | `US-05` Git publication interruption              | `Pending` | `US-04`      | Planned | Git/pub fault tests        | No duplicate PR/push, partial side effects detected, remote reconciled, stale worker fenced                       | Planned      | —                                                         |
| E7   | `US-06` Lease expiry and stale worker behavior    | `Pending` | `US-05`      | Planned | Lease expiry tests         | Stale worker mutation blocked, fencing effective, single publication owner                                        | Planned      | —                                                         |
| E7   | `US-07` PostgreSQL outage and recovery            | `Pending` | `US-06`      | Planned | Postgres outage tests      | Accurate error classification, bounded retry, consistency preserved                                               | Planned      | Needs Ubuntu CI Postgres + local fault mocks              |
| E7   | `US-08` GitHub API outage and recovery            | `Pending` | `US-07`      | Planned | GitHub API fault tests     | Bounded retries, no duplicate side effects, remote state reconciled                                               | Planned      | Mocked GitHub HTTP in tests                               |
| E7   | `US-09` Process restart with pending jobs         | `Pending` | `US-08`      | Planned | Restart recovery tests     | Intended state transitions, safe ownership, no false completion                                                   | Planned      | —                                                         |
| E7   | `US-10` Cancellation during execution             | `Pending` | `US-09`      | Planned | Cancellation fault tests   | Cancellation honored at checkpoints, safe cleanup, auditable, no post-cancel publish                              | Planned      | —                                                         |
| E7   | `US-11` Concurrent recovery                       | `Pending` | `US-10`      | Planned | Concurrency fault tests    | Deterministic single-owner fencing under simultaneous recovery attempts                                           | Planned      | —                                                         |
| E7   | `US-12` Duplicate webhook delivery                | `Pending` | `US-11`      | Planned | Webhook idempotency tests  | Duplicate delivery deduplicated, single run per idempotency key, auditable                                        | Planned      | —                                                         |

---

## Phase 3 — E8: Observability & Operational Intelligence (`US-01`..`US-09`)

| Epic | Story                                     | Status    | Dependencies | PR      | Tests                             | Acceptance Criteria                                                                                                     | Verification | Limitations / Decisions / Risks                          |
| :--- | :---------------------------------------- | :-------- | :----------- | :------ | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------- | :----------- | :------------------------------------------------------- |
| E8   | Arch (`docs/epics/e8/architecture.md`)    | `Pending` | E7           | Planned | Arch review                       | Audit existing telemetry (`auditEvents`, `activityService`, `run-telemetry`, `heal-timeline`) & define canonical schema | Planned      | Additive over `auditEvents`/contracts; zero DB migration |
| E8   | `US-01` Canonical lifecycle event model   | `Pending` | E8 Arch      | Planned | Schema + consistency tests        | Consistent events across intake through PR publication & failure                                                        | Planned      | —                                                        |
| E8   | `US-02` Run timeline                      | `Pending` | `US-01`      | Planned | Timeline ordering tests           | Stable timestamps/ordering, correlation IDs, events vs inferred state distinguished                                     | Planned      | —                                                        |
| E8   | `US-03` Worker & lease observability      | `Pending` | `US-02`      | Planned | Lease telemetry + redaction tests | Assignment, acquisition, renewal, expiry, reclaim, fencing recorded cleanly                                             | Planned      | Secret/token redaction verified                          |
| E8   | `US-04` Validation telemetry              | `Pending` | `US-03`      | Planned | Validation parser/telemetry tests | Stages, test counts, pass/fail/skip, duration, env recorded without claiming completeness                               | Planned      | —                                                        |
| E8   | `US-05` Model telemetry                   | `Pending` | `US-04`      | Planned | Usage/cost honesty tests          | Model ID, duration, tokens, retries, failure class, cost only when verified                                             | Planned      | `unavailable` preserved when pricing absent              |
| E8   | `US-06` Git & publication telemetry       | `Pending` | `US-05`      | Planned | Git/PR telemetry tests            | Branch/patch/commit/reconcile/PR creation & failure events recorded                                                     | Planned      | —                                                        |
| E8   | `US-07` Failure classification            | `Pending` | `US-06`      | Planned | Classifier tests                  | Structured taxonomy with explicit uncertainty (`unknown` / `unclassified`)                                              | Planned      | —                                                        |
| E8   | `US-08` Run tracing and correlation       | `Pending` | `US-07`      | Planned | Correlation propagation tests     | Trace/correlation IDs propagated across API -> worker -> DB -> sandbox -> Git/GitHub                                    | Planned      | —                                                        |
| E8   | `US-09` Operational dashboard integration | `Pending` | `US-08`      | Planned | Desktop/GUI + IPC tests           | Minimal non-disruptive UI surface for timeline, worker, validation, attempts, recovery, PR                              | Planned      | Headless DOM via Vitest/RTL                              |

---

## Phase 4 — E9: Repair Quality & Adversarial Evaluation (`US-01`..`US-10`)

| Epic | Story                                  | Status    | Dependencies | PR      | Tests                     | Acceptance Criteria                                                                                                                                              | Verification | Limitations / Decisions / Risks                                                                                            |
| :--- | :------------------------------------- | :-------- | :----------- | :------ | :------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- | :------------------------------------------------------------------------------------------------------------------------- |
| E9   | Arch (`docs/epics/e9/architecture.md`) | `Pending` | E8           | Planned | Arch review               | Benchmark methodology & metric formulas                                                                                                                          | Planned      | Subject to `D-01` (TS/Node benchmark fixtures vs Python/pytest)                                                            |
| E9   | `US-01`..`US-10` Sequential Eval Suite | `Pending` | E9 Arch      | Planned | `benchmark.test.ts` + CLI | Dataset spec, fixtures, baseline repro, repair correctness, regression, false acceptance, refusal accuracy, cost/efficiency, config comparison, honest reporting | Planned      | Offline deterministic & scripted candidate provenance kept strictly explicit (`liveLlmEvaluation.status = 'not_measured'`) |

---

## Phase 5 — E10: GitHub App Security & Permission Hardening (`US-01`..`US-11`)

| Epic | Story                                                    | Status    | Dependencies | PR      | Tests                    | Acceptance Criteria                                                                                                                                                       | Verification | Limitations / Decisions / Risks      |
| :--- | :------------------------------------------------------- | :-------- | :----------- | :------ | :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------- | :----------------------------------- |
| E10  | Threat Model (`docs/epics/e10/security-threat-model.md`) | `Pending` | E8           | Planned | Audit review             | Assets, trust boundaries, actors, surfaces, controls, risks, assumptions                                                                                                  | Planned      | Flag `autoMerge` `D-02` tension      |
| E10  | `US-01`..`US-11` Sequential Security Hardening           | `Pending` | E10 Model    | Planned | Security & Docker suites | Permission audit, token lifecycle, webhooks, authz, repo isolation, SSRF/metadata, secret leakage, model privacy doc, sandbox containment, abuse limits, regression suite | Planned      | Docker live oracle runs on Ubuntu CI |

---

## Phase 6 — E11: Repair Reviewer Experience (`US-01`..`US-08`)

| Epic | Story                                                            | Status    | Dependencies | PR      | Tests                         | Acceptance Criteria                                                                                                                                                         | Verification | Limitations / Decisions / Risks                         |
| :--- | :--------------------------------------------------------------- | :-------- | :----------- | :------ | :---------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------- | :------------------------------------------------------ |
| E11  | Arch (`docs/epics/e11/architecture.md`)                          | `Pending` | E8, E10      | Planned | UI/UX audit                   | Reviewer information architecture over existing evidence data                                                                                                               | Planned      | —                                                       |
| E11  | `US-01`..`US-08` Reviewer Packet, Evidence, Usability & Protocol | `Pending` | E11 Arch     | Planned | Vitest GUI + a11y + IPC tests | Evidence provenance, diff navigation, test counts, attempt history, explicit failures/limitations, auditable HITL workflow, GUI/a11y tests, unexecuted think-aloud protocol | Planned      | Human think-aloud sessions `Pending` (never fabricated) |

---

## Phase 7 — Final Cross-Epic Audit

| Epic    | Item                                      | Status    | Dependencies | Artifact                                           | Acceptance Criteria                                                                                                                                                                                            |
| :------ | :---------------------------------------- | :-------- | :----------- | :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 7 | Final Cross-Epic Audit & Readiness Report | `Pending` | E7–E11       | `docs/roadmap/adamant-next-roadmap-final-audit.md` | Verified classification across all stories (`Implemented`, `Locally verified`, `CI verified`, `Independently audited`, `PR opened`, `PR merged`, `Stakeholder validated`, `Pending`, `Deferred`, `Unverified`) |
