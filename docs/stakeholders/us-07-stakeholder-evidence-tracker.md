# Phase 1 / US-07 — Stakeholder Evidence Tracker & Requirements Traceability

- **Status:** `Infrastructure Ready — Zero Live Stakeholder Sessions Recorded Yet`
- **Honesty Rule:** Requirements originating from repository docs or code carry `Document-Analysis` or `Team-Decision` provenance only. **Zero requirements may enter `Stakeholder-Validated` until a real interview, workshop, clarification, or walkthrough row with an `Evidence Reference` is logged below.**

---

## 1. PII & Evidence Hygiene Rules

- Use pseudonymous role identifiers (`Maintainer-01`, `Contributor-02`, `GitHubAdmin-01`, `Reviewer-03`, `Instructor-01`).
- Never store full names, personal email addresses, IP addresses, repository secrets, private organization tokens, or unredacted production logs in the tracker.
- Link observations only to non-sensitive session record IDs (`M-XX`, `C-XX`, `GA-XX`, `RW-XX`, `TC-XX`, `IC-XX`).

---

## 2. Stakeholder Evidence Log Schema & Active Entries

Required columns per observation:

| Entry ID                                         | Participant Role | Session Date | Elicitation Technique       | Scenario / Question | Observation | Requirement Candidate | Conflict (`None` / ID) | Confirmation Status (`Pending` / `Observed` / `Confirmed` / `Rejected`) | Evidence Reference                   |
| :----------------------------------------------- | :--------------- | :----------- | :-------------------------- | :------------------ | :---------- | :-------------------- | :--------------------- | :---------------------------------------------------------------------- | :----------------------------------- |
| _(Template Example Only — No Sessions Recorded)_ | `Maintainer-01`  | `YYYY-MM-DD` | `Semi-structured interview` | `US-01 Q2.2`        | _unfilled_  | `REQ-SH-XXX`          | `None`                 | `Pending`                                                               | `docs/stakeholders/sessions/M-01.md` |

> **Current Count of Logged External / Team Elicitation Sessions:** `0` (`M-XX: 0`, `C-XX: 0`, `GA-XX: 0`, `RW-XX: 0`, `TC-XX: 0`, `IC-XX: 0`).

---

## 3. Requirements Traceability Matrix (Current Baseline Provenance)

Strictly distinguishes four provenance tiers:

1. **`Document-Analysis`** — Derived from Foundation / architecture / repository specifications (`origin/main`).
2. **`Team-Decision`** — Active technical rule established in codebase/process, subject to stakeholder confirmation where conflicted.
3. **`Stakeholder-Validated`** — **Currently empty (`0`)** pending real execution of `US-01`–`US-06`.
4. **`Pending`** — Unresolved requirement or scope question awaiting stakeholder/team/instructor evidence.

| Req ID      | Requirement Summary                                                                                                              | Provenance Category                   | Source / Evidence Basis                                                                                    | Conflicts / Notes                           | Target Epic / Story                     | Validation Status                                     |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------ | :--------------------------------------------------------------------------------------------------------- | :------------------------------------------ | :-------------------------------------- | :---------------------------------------------------- |
| `REQ-DA-01` | Bounded patches must protect test files, CI workflows, configs, and policy/security internals (`<= 3` files, `<= 150` lines).    | `Document-Analysis` + `Team-Decision` | Foundation brief + `server/security/bounded-patch-policy.ts`, `server/agent/patch-policy.ts`               | Aligns across codebase & Foundation         | `E9`, `E10`                             | Code-enforced; **Stakeholder-Validated: Pending**     |
| `REQ-DA-02` | Baseline CI/security failure must be reproduced before trusting a candidate pass, without hiding skips.                          | `Document-Analysis` + `Team-Decision` | Foundation brief + `server/agent/nodes.ts`, `server/security/worker-reproduction.ts`                       | Aligns cleanly                              | `E7`, `E8`, `E9`, `E11`                 | Code-enforced; **Stakeholder-Validated: Pending**     |
| `REQ-DA-03` | Worker leases, generation fencing, and bounded recovery must prevent stale workers from mutating remote PRs/DB state.            | `Team-Decision`                       | `docs/epics/e6/us-08/`, `server/worker/runs.ts`, `server/worker/heartbeat.ts`                              | Needs fault-injection proof in E7           | `E7`, `E8`                              | Code-enforced (US-08); **Chaos Proof: E7**            |
| `REQ-DA-04` | Cost and live-LLM evaluation metrics must remain explicitly `unavailable` / `not_measured` when backing data is absent.          | `Team-Decision`                       | `server/api/services/run-telemetry.ts`, `server/eval/runner.ts`                                            | Aligns with US-10 / US-11                   | `E8`, `E9`, `E11`                       | Code-enforced; **Stakeholder-Validated: Pending**     |
| `REQ-DA-05` | GitHub App permissions checked are strictly `Contents: write`, `Pull requests: write`, `Actions: read`; tokens stay memory-only. | `Document-Analysis` + `Team-Decision` | `server/worker/doctor.ts`, `server/worker/github.ts`, `docs/backend-architecture.md`                       | Needs GitHub Admin confirmation via `US-03` | `E10`                                   | Audit & hardening in E10; **Admin Sign-off: Pending** |
| `REQ-PD-01` | Supported repair target language: Python/`pytest` (Foundation) vs TypeScript/Node.js (`origin/main` checkout).                   | `Pending`                             | Foundation vs `docs/product.md`, `docs/heal-mvp-plan.md`, `docs/m3-3-security-healing-integration-plan.md` | **Active Conflict (`D-01` / `BL-F03`)**     | `US-01`, `US-06`, `E9`                  | **Pending Instructor & Maintainer Decision**          |
| `REQ-PD-02` | Merge authority: strict **"No MVP automatic merging"** vs legacy `autoMerge()` fallback (`server/worker/runs.ts:171-176`).       | `Pending`                             | Foundation vs `server/worker/runs.ts`                                                                      | **Active Conflict (`D-02` / `BL-F02`)**     | `US-01`, `US-03`, `US-06`, `E10`, `E11` | **Pending Team & Instructor Confirmation**            |
| `REQ-PD-03` | Candidate retry limit: `<= 2` attempts (Foundation) vs `tries ?? 3` (`server/agent/deep.ts`).                                    | `Pending`                             | Foundation vs `server/agent/deep.ts`                                                                       | **Active Conflict (`D-03` / `BL-F04`)**     | `US-01`, `US-06`, `E9`                  | **Pending Team & Instructor Confirmation**            |
| `REQ-PD-04` | Desktop Electron local orchestrator vs hosted VPS API/worker delivery emphasis.                                                  | `Pending`                             | `docs/local-orchestrator.md` vs `docs/product.md`                                                          | **Needs Alignment (`D-04`)**                | `US-06`, `E8`, `E11`                    | **Pending Instructor Clarification**                  |
| `REQ-PD-05` | Governance alignment on missing `AGENTS.md` referenced by `.github/pull_request_template.md`.                                    | `Pending`                             | `.github/pull_request_template.md` vs `origin/main`                                                        | **Missing File (`D-06` / `BL-F01`)**        | `US-05`, `US-06`                        | **Pending Team Contract Ratification**                |
| `REQ-PD-06` | Reviewer usability validation across failure, diff, validation, attempts, security, limitations & HITL controls.                 | `Pending`                             | `US-04` protocol; **0 walkthroughs completed**                                                             | Waiting live reviewer think-aloud runs      | `E11`                                   | **Unvalidated — Pending Real Walkthroughs**           |

---

## 4. Validation Checklist for Phase 1 Process Kit

| Artifact                                                                               | Purpose & Required Topics Verified                                                                        | Fabricated Evidence Present?        |
| :------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- | :---------------------------------- |
| [us-01-maintainer-interview-guide.md](us-01-maintainer-interview-guide.md)             | 9 maintainer topics + session template (`US-01`)                                                          | No (`0` sessions claimed)           |
| [us-02-contributor-interview-guide.md](us-02-contributor-interview-guide.md)           | 3 scenarios + 7 contributor topics + session template (`US-02`)                                           | No (`0` sessions claimed)           |
| [us-03-github-admin-permission-workshop.md](us-03-github-admin-permission-workshop.md) | 7 permission cards + verified `doctor.ts` permission baseline + record (`US-03`)                          | No (`0` workshops claimed)          |
| [us-04-reviewer-walkthrough-kit.md](us-04-reviewer-walkthrough-kit.md)                 | 7-stage walkthrough script + record (`US-04`)                                                             | No (`0` walkthroughs claimed)       |
| [us-05-team-contract-workshop.md](us-05-team-contract-workshop.md)                     | Agenda + 10 team-contract topics + `R01–R10` roster (`US-05`)                                             | No (`0` signatures claimed)         |
| [us-06-instructor-clarification-brief.md](us-06-instructor-clarification-brief.md)     | 5 course clarification topics (`desktop`, `language`, `security`, `artifacts`, `eval`) + record (`US-06`) | No (`0` instructor answers claimed) |
| [us-07-stakeholder-evidence-tracker.md](us-07-stakeholder-evidence-tracker.md)         | PII-safe tracker schema + 4-tier honest provenance traceability matrix (`US-07`)                          | No (`Stakeholder-Validated: 0`)     |
