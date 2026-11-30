# Phase 1 / US-02 — Contributor Scenarios & Interview Guide

- **Status:** `Prepared — Ready for Elicitation` (zero interviews conducted yet; no fabricated participant observations)
- **Target Participant Role:** Feature contributors / day-to-day developers submitting pull requests or pushing commits to monitored repositories
- **Duration Target:** 25–35 minutes
- **Privacy Rule:** Record technical workflow feedback by role tag only; avoid personal emails, names, or secrets.

---

## 1. Grounded Scenario Vignettes (Read Before Questioning)

Present each realistic scenario neutrally so contributors react to concrete workflows rather than abstract preferences:

- **Scenario A (Branch & Attribution Integrity):** You push commit `abc123` on a feature/default branch and CI fails. Adamant starts a run in an isolated worktree targeting branch `adamant/{run_id}` without rewriting or force-pushing your working branch.
- **Scenario B (Mid-Flight Human Takeover / Cancellation):** While Adamant is generating or validating candidate #1, you realize the bug requires a broader architectural fix and click Stop/Cancel (`POST /runs/:id/stop`), or push your own fix PR.
- **Scenario C (Repair Outcomes & Attribution):** Adamant opens a candidate PR attributed clearly as `Made with Adamant` (`awaiting_hitl`) or terminates with `failed` / `report_only` and a diagnostic summary.

---

## 2. Structured Interview Questions (7 Core Areas)

### 1. Branch Preservation

- Q1.1: What guarantees do you need that an automated helper will **never** commit to, amend, rebase, or force-push your own feature branch?
- Q1.2: Does isolating fixes on `adamant/{run_id}` into an independent PR targeting the base branch prevent race conditions with your active local branch?

### 2. Author Identity

- Q2.1: Should repair commits and PR descriptions be attributed strictly to the Adamant bot/app identity, or should the triggering user also appear (`co-author`, requester metadata)?
- Q2.2: How would you react if a bot commit carried your Git author identity without your line-by-line signature?

### 3. Predictable Repair Behavior

- Q3.1: Which contributor mistakes feel appropriate for automated assistance (e.g., typo/null check/regression within <= 3 files & 150 lines) vs edits you consider surprising or intrusive?
- Q3.2: How important is deterministic stopping behavior (hard attempt limits `2` or `3`, refusing when baseline tests cannot reproduce) vs keeping trying noisily?

### 4. PR Ownership

- Q4.1: Once Adamant opens a repair PR into `awaiting_hitl`, who owns responding to review comments, requesting changes (`request_changes`), aborting (`abort`), or fixing follow-up failures?
- Q4.2: If a contributor closes or modifies an Adamant PR manually, what reconciliation behavior prevents Adamant from reopening duplicates?

### 5. Notification

- Q5.1: How should you be notified when Adamant opens a candidate PR on code you authored vs when it aborts or enters `report_only`?
- Q5.2: What triggers alert fatigue vs helpful feedback during active coding?

### 6. Cancellation

- Q6.1: When you cancel an active run (`stop`), how fast must remote push/PR side effects halt—including any in-flight validation finishing concurrently?
- Q6.2: After cancelling a run, what status/audit confirmation confirms zero orphan branches or unexpected PRs were opened?

### 7. Repair Transparency

- Q7.1: What minimum explanation helps you understand **why** Adamant modified your code rather than blindly distrusting the patch?
- Q7.2: Should unsuccessful attempts (rejected diffs, policy blocks, test failures before the passing candidate) be visible to contributors, or hidden?

---

## 3. Contributor Session Record Template (Copy Per Session)

```markdown
# Contributor Interview Record — Session [C-XX]

- **Status:** `[ ] Completed  [ ] Reviewed  [ ] Logged in US-07 Tracker`
- **Session Date (YYYY-MM-DD):** _unfilled_
- **Interviewer(s):** _unfilled_
- **Participant Profile:** e.g., Student / OSS / team contributor, primary language, PR frequency

## Findings Across 7 Areas

1. **Branch Preservation:**
2. **Author Identity:**
3. **Predictable Repair Behavior:**
4. **PR Ownership:**
5. **Notification:**
6. **Cancellation Behavior:**
7. **Repair Transparency:**

| Candidate Req ID | Scenario / Question | Observation | Alignment / Conflict with Baseline | Evidence Ref |
| :--------------- | :------------------ | :---------- | :--------------------------------- | :----------- |
| `REQ-C-XX-01`    | _unfilled_          | _unfilled_  | _unfilled_                         | `C-XX`       |
```
