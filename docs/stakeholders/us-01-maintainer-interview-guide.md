# Phase 1 / US-01 — Maintainer Interview Guide & Record Template

- **Status:** `Prepared — Ready for Elicitation` (zero interviews conducted yet; do not record fabricated responses)
- **Target Participant Role:** Primary maintainers of small, team-controlled repositories (Foundation brief targets small Python/`pytest` repositories; note Decision `D-01` — current `origin/main` implements TypeScript/Node.js with Python deferred, so interview prompts explore maintainer expectations cleanly without overstating current runtime support).
- **Duration Target:** 30–40 minutes (semi-structured)
- **Privacy Rule:** Record role, repository scale/profile, and technical observations only; do not store unnecessary PII, private repo URLs unless authorized, or credentials.

---

## 1. Session Setup & Context Calibration (3 minutes)

1. Confirm participant consent for note-taking and anonymized requirements traceability (`US-07`).
2. Brief neutral framing (do not pitch features as guaranteed):
   > "We are designing Adamant, an evidence-driven repair assistant that observes failing CI or supported security checks, attempts to reproduce the failure in an isolated sandbox, generates bounded patch candidates without altering tests or CI workflows, and opens a reviewable PR or surfaces a failure report for human review."
3. Context probe: Ask about their repository stack (`pytest` vs JS/TS test runners), team size, typical CI cadence, and how long broken builds sit unresolved today.

---

## 2. Semi-Structured Interview Prompts (9 Core Topic Areas)

### Topic 1 — Current Debugging and Repair Workflows

- Q1.1: Walk through the last two times CI went red on your main or feature branch. What signals did you look at first?
- Q1.2: How much time typically passes between CI failing and a maintainer triaging or fixing it?
- Q1.3: Which recurring failures feel safe and repetitive vs tedious or high-risk?

### Topic 2 — Trust and Safety Expectations

- Q2.1: What single mistake by an automated repair tool would cause you to uninstall it immediately?
- Q2.2: Under what conditions—if any—would you trust an automated PR? (Confirm baseline stance on human review before merge vs auto-merge.)
- Q2.3: Which invariants must **never** be modified automatically (tests, lockfiles, CI configs, security checks, deployment scripts)?

### Topic 3 — Failure Reproduction Requirements

- Q3.1: Before a tool writes a single line of code, what proof do you expect that it actually reproduced your baseline failure?
- Q3.2: How should Adamant behave when a CI failure is flaky, environment-specific, or fails to reproduce locally/in sandbox?

### Topic 4 — Patch Review Requirements

- Q4.1: What diff size (files and changed lines) feels fast and safe to review in < 5 minutes? (Compare against current policy: 3 files / 150 lines; Foundation candidate cap: 2 vs 3 attempts.)
- Q4.2: When reviewing a candidate fix, what do you check first: diff, test output, regression checks, or attempt history?

### Topic 5 — Repository Access Concerns

- Q5.1: How comfortable is your team granting `Contents: write`, `Pull requests: write`, and `Actions: read` on a scoped GitHub App installation (`server/worker/doctor.ts`)?
- Q5.2: Do you require branch protection rules preventing force pushes and protecting `main`, restricting the agent solely to branches like `adamant/{run_id}`?

### Topic 6 — Acceptable Repair Boundaries

- Q6.1: Which failure classes should remain strictly out of scope (`report_only` instead of code patch)? Examples: secrets missing, infra timeouts, DB migrations, workflow YAML changes, dependency major upgrades, performance refactors.
- Q6.2: For security findings (e.g., CWE-22 path traversal or vulnerable dependencies), what extra verification do you require before touching source code?

### Topic 7 — Notification Expectations

- Q7.1: How and when should Adamant notify you when a run starts, waits for human approval (`awaiting_hitl`), exhausts retries, or gets stopped?
- Q7.2: What signal-to-noise threshold prevents notification fatigue (PR comments, desktop notifications, watch streams)?

### Topic 8 — Evidence Expectations

- Q8.1: What exact artifacts inside a PR body or Desktop review pane prove the fix did not pass merely by skipping tests or narrowing coverage?
- Q8.2: If an inference provider failed or pricing telemetry is missing, how should Adamant display usage/cost or partial results?

### Topic 9 — Limitations and Refusal Behavior

- Q9.1: When Adamant refuses to generate a patch (duplicate candidate, policy block, un-reproducible failure, unsupported language/framework), what explanation helps you pick up manually?
- Q9.2: Would you rather receive zero PR and a clear diagnostic note, or a draft PR with partial/unverified edits?

---

## 3. Interview Record Template (Copy Per Session)

```markdown
# Maintainer Interview Record — Session [M-XX]

- **Status:** `[ ] Completed  [ ] Reviewed  [ ] Logged in US-07 Tracker`
- **Session Date (YYYY-MM-DD):** _unfilled_
- **Interviewer(s):** _unfilled_
- **Participant Role & Stack (no unnecessary PII):** e.g., Primary maintainer, small team Python/pytest or TS/Node repo, CI runner used
- **Language / Runtime Note (`D-01`):** _record stack expectations_

## Observations by Topic

1. **Current Debugging & Repair Workflows:**
2. **Trust & Safety Expectations:**
3. **Failure Reproduction Requirements:**
4. **Patch Review Requirements (max files/lines/candidates):**
5. **Repository Access Concerns:**
6. **Acceptable Repair Boundaries (auto-merge vs HITL, out-of-scope):**
7. **Notification Expectations:**
8. **Evidence Expectations:**
9. **Limitations & Refusal Behavior:**

## Candidate Requirements, Conflicts & Follow-ups

| Candidate Req ID | Observation Summary | Aligns / Conflicts with Baseline (`origin/main` or Foundation) | Confirmation Status (`Candidate` / `Team Review`) | Evidence Ref |
| :--------------- | :------------------ | :------------------------------------------------------------- | :------------------------------------------------ | :----------- |
| `REQ-M-XX-01`    | _unfilled_          | _unfilled_                                                     | `Candidate`                                       | `M-XX`       |
```
