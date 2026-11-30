# Phase 1 / US-05 — Ten-Student Team Contract Facilitated Workshop

- **Status:** `Prepared — Ready for Team Facilitation` (awaiting real team ratification)
- **Team Context:** Ten-member Adamant engineering team (historically structured across `R1–R10` in [Mid-Eval Plan](../mid-eval-backend-plan.md), now spanning E7–E11 workstreams + Scrum roles)
- **Workshop Duration:** 60 minutes (agenda + ratifiable team agreement draft + signature roster)

---

## 1. Facilitated Agenda (60 Minutes)

1. **00–10 min — Role & Pair Calibration:** Map 10 members into five cross-functional pairs (e.g., Resilience/Worker, Observability/API, Evaluation/Agent, Security/Sandbox, Desktop/UX) plus rotating Scrum Master & QA/Audit Lead.
2. **10–25 min — Engineering, Git & PR Rules:** Lock branch naming, isolated worktrees, PR size limits, mandatory checks, and non-negotiable security boundaries.
3. **25–40 min — Testing, DoD & Sprint Cadence:** Agree on Definition of Done, flaky test handling, CI ownership, and sprint story-point commitments.
4. **40–50 min — Conflict Resolution & Escalation:** Commit to concrete tie-breaking timelines and mentor/instructor escalation thresholds.
5. **50–60 min — Readback & Contract Ratification:** Record explicit dissent/exceptions and collect signatures from all 10 team members.

---

## 2. Team Contract Working Draft (All 10 Required Sections)

### 1. Team Responsibilities (Collective Ownership)

- Every team member upholds MVP scope discipline (zero unapproved auto-merge, zero production credential exposure, zero hidden skips, zero DB schema drift without `db:generate`).
- Every pull request must preserve prior engineering work and pass the full CI gate before review completion.

### 2. Pair Responsibilities (Paired Ownership & Continuity)

- Five engineering pairs co-own primary modules (implementation author + adversarial reviewer/tester partner):
  - Pair A: Worker durability, leases & fault injection (`server/worker/`)
  - Pair B: API contracts, observability & tracing (`packages/contract/`, `server/api/`)
  - Pair C: Evaluation suite & repair loop quality (`server/eval/`, `server/agent/`)
  - Pair D: GitHub App security, sandbox & policy gates (`server/security/`, `server/sandbox/`)
  - Pair E: Desktop Electron UX, IPC & reviewer flow (`apps/desktop/`)
- Pairs sync daily asynchronously and swap navigator/driver roles weekly to eliminate single-point-of-failure silos.

### 3. Engineering Conventions

- Strict TypeScript (`pnpm typecheck`), Prettier (`pnpm format:check`), ESLint (`pnpm lint`), and zero `any`/unsafe `innerHTML` shortcuts.
- Preserve strict module boundaries: `server/api` never imports `server/agent`; secrets redacted before DB/logs/UI via `server/shared/redact.ts`.
- Action item (`D-06`): Agree whether to author a concise root `AGENTS.md` matching `.github/pull_request_template.md` or update the PR template.

### 4. Code Review Standards

- At least one non-author peer reviewer inspects every PR's diff, acceptance tests, failure/skip ledger, and security invariants.
- Reviewers check behavior and edge-case failure modes—not formatting alone.

### 5. Branching and PR Practices

- Authoritative base is always fetched `origin/main` (never stale local branches).
- Branch naming convention: `feat/<story-or-area>`, `fix/<issue>`, `docs/<topic>`, `security/<topic>`.
- Small cohesive PRs (`1–3` related user stories maximum); **never force-push shared branches** and **never self-merge** unreviewed PRs.
- Use `.github/pull_request_template.md` honestly (check only commands actually executed).

### 6. Definition of Done (DoD)

A story is `Done` only when **all** apply:

1. Code + docs implemented within approved scope boundaries.
2. Targeted unit/integration/UI tests added and passing locally.
3. Static gates pass (`pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, Drizzle `db:generate` parity check).
4. Independent diff & adversarial edge-case check completed; skips/limitations reported verbatim.
5. Scoped PR opened and GitHub Actions CI (`Check` + `Windows desktop and Git`) passes green.

### 7. Sprint Commitments

- Implement and finish stories sequentially (`PLAN -> IMPLEMENT -> TEST -> AUDIT -> DOCUMENT -> REPORT`), prioritizing depth over rushing incomplete PRs.
- Flag blockers (environment gaps, schema conflicts, failing CI) within 24 hours so pairs rebalance smoothly.

### 8. Conflict Resolution

- **Tier 1 (Technical Disagreement):** Pair discusses using written pros/cons tied to security/reliability specs (max 24 hours).
- **Tier 2 (Architectural Tie):** Short 15-minute full-team review; majority vote or safest fail-closed option wins.
- **Tier 3 (Scope / Grading Impact):** Escalate promptly to course instructor/TA using [US-06 Clarification Brief](us-06-instructor-clarification-brief.md).

### 9. Testing Responsibilities

- Every bug fix or feature includes regression tests reproducing failure before/without the fix.
- Never weaken assertions, skip failing CI suites silently, or claim mocked/skipped runs as live integration proof (`Rule 3 — No fake validation`).

### 10. Communication Expectations

- Asynchronous status updates (completed, next, blocker) posted cleanly in the team channel; synchronous standups remain concise (< 15 min).
- Urgent security issues (`P0`) or broken `main` CI receive immediate priority over feature work.

---

## 3. Team Ratification Roster (Unfilled Template)

| Seat  | Member Name / Handle | Pair / Workstream | Agreed (`Yes/No`) | Exception Notes | Date |
| :---- | :------------------- | :---------------- | :---------------- | :-------------- | :--- |
| `R01` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R02` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R03` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R04` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R05` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R06` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R07` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R08` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R09` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
| `R10` | _unfilled_           | _unfilled_        | `[ ]`             | —               | —    |
