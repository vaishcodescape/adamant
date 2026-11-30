# Adamant Next Engineering Roadmap — Master Execution Report

- **Started:** 2026-11-30
- **Authoritative Base (`origin/main`):** `d3530ad0c423436bfd9a7704882c1ce14070421c` (`Merge pull request #188 from vaishcodescape/test/comprehensive-testing-suite`)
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

| Check Date   | Scope / Branch                     | Environment                                         | Command                                                                    | Result                  | Exact Details / Skips                                                                                 |
| :----------- | :--------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------- | :---------------------- | :---------------------------------------------------------------------------------------------------- |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm format:check`                                                        | `Passed`                | Exit `0`                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm typecheck`                                                           | `Passed`                | Exit `0`                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm lint`                                                                | `Passed`                | Exit `0`                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm build`                                                               | `Passed`                | Exit `0`                                                                                              |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `DATABASE_URL=postgres://unused pnpm --filter @adamant/server db:generate` | `Passed`                | `No schema changes, nothing to migrate`                                                               |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test:desktop`                                                        | `Passed`                | `12/12` pass, `0` fail, `0` skip                                                                      |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test:mocha`                                                          | `Passed`                | `4` passing                                                                                           |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test:system`                                                         | `Passed`                | `16/16` pass                                                                                          |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test:nfr`                                                            | `Passed`                | `9/9` pass                                                                                            |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test:gui`                                                            | `Passed`                | `6` files / `12` tests pass                                                                           |
| `2026-11-30` | Baseline `origin/main` (`d3530ad`) | Windows local (`D:\adamant-roadmap-p0`)             | `pnpm test`                                                                | `Passed (OS/Env Skips)` | `2791` pass, `0` fail, `8` test skips (POSIX/symlink/Docker) + `7` Postgres suite skips               |
| `2026-11-30` | Baseline PR `#188` (`d3530ad`)     | GitHub Actions (`ubuntu-latest` + `windows-latest`) | `gh pr checks 188` (Run `46375236867`)                                     | `Passed`                | `Check` (`3m51s`, incl. Postgres 16 + Docker `test:docker` `7/7`), `Windows desktop and Git` (`1m3s`) |

---

## 5. PR Register

| PR #                                                                            | Branch | Base | Title / Scope | Head SHA | CI Status | Merge Status |
| :------------------------------------------------------------------------------ | :----- | :--- | :------------ | :------- | :-------- | :----------- |
| _(None opened yet for next-roadmap; PRs `#182–#188` confirmed merged baseline)_ | —      | —    | —             | —        | —         | —            |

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
