# Phase 1 / US-04 — Reviewer Prototype Walkthrough Kit

- **Status:** `Prepared — Walkthrough Not Yet Performed` (do **not** claim completion until real participant feedback is recorded)
- **Target Surface Under Evaluation:** Desktop Heals Inspector (`HealSurface`, `HealSupervisionPanel`, sandbox/diff/evidence panes) + Generated GitHub PR summary (`server/agent/pr.ts`)
- **Methodology:** Task-based cognitive walkthrough + structured think-aloud evaluation

---

## 1. Pre-Session Rules (Honest Evidence Protocol)

- Never prompt the reviewer toward an intended click path before recording their natural navigation behavior.
- Explicitly note places where the reviewer hesitates, misreads status badges, or asks _"Did this test actually pass or just skip?"_
- Keep walkthrough findings separated into: **Observed Behavior**, **Comprehension Friction**, **Trust Impact**, and **Requested Change**.

---

## 2. Structured 7-Stage Walkthrough Script

### Stage 1 — Baseline Failure Understanding

- **Task Given to Reviewer:** _"Inspect Run `X`. Before looking at any fix, tell me what originally failed, on what branch/SHA, and whether Adamant actually reproduced the failure."_
- **Artifacts Shown:** Triage evidence (`category`, `reasonCode`, `filePath:lineNumber`, `parsedError`, `failingTests`) and attempt `0` baseline sandbox verdict.
- **Check Questions:**
  - Can the reviewer identify the exact commit (`baseSha`) and failing command without scrolling raw full logs?
  - Is the difference between _"reproduced baseline failure"_ and _"unreproducible / flaky check"_ unambiguous?

### Stage 2 — Patch Diff Inspection

- **Task Given to Reviewer:** _"Read the proposed patch diff and explain what files changed, how many lines changed, and whether any tests or workflows were touched."_
- **Artifacts Shown:** Parsed unified diff viewer (`DiffView`), changed-files summary, bounded limits indicator (`<= 3` files, `<= 150` lines).
- **Check Questions:**
  - Are file paths, line additions/deletions, and context hunks easy to scan?
  - Is protected-file adherence immediately verifiable without inspecting raw git CLI output?

### Stage 3 — Validation Evidence Verification

- **Task Given to Reviewer:** _"Decide whether you believe the validation proved both bug repair and zero regressions."_
- **Artifacts Shown:** Sandbox result (`attemptNumber`, `candidateHash`, `commands`, `verdict`, `exitCode`, `artifactRef`) and `evidenceSummary` (`testedChecks`, `untestedNote`, `uncertainItems`).
- **Check Questions:**
  - Can the reviewer see exact commands executed, skips, failures, and environment context (Docker vs mocked/local)?
  - Does anything visually overstate validation completeness when checks were skipped or missing?

### Stage 4 — Attempt History Review

- **Task Given to Reviewer:** _"Determine how many repair attempts ran, why earlier attempts failed or were rejected, and whether worker restarts/recoveries happened."_
- **Artifacts Shown:** `patchAttempts` ledger (`attemptNumber`, `candidateHash`, `outcome`, `failureReason`), worker `recoveryCount`, and lease state.
- **Check Questions:**
  - Can the reviewer distinguish a policy rejection vs malformed diff vs failing test attempt?

### Stage 5 — Security Results Inspection

- **Task Given to Reviewer:** _"Check whether the run introduced security risks, violated protected files, or passed CWE-22 / OSV / bounded-patch gates."_
- **Artifacts Shown:** Security finding links (`cweId`, `reproduced`, `oracleStatus`), redaction confirmation, `bounded-patch-policy` validation status, and `autoMerged: false`.
- **Check Questions:**
  - For a security run (`awaiting_hitl`), is the mandatory human-review requirement unmistakable?

### Stage 6 — Limitations & Honest Gaps Comprehension

- **Task Given to Reviewer:** _"Find what Adamant could NOT verify or measure in this run (cost, skipped tests, untested candidate, uncertain failure cause)."_
- **Artifacts Shown:** `limitations[]`, `uncertainItems[]`, `cost.status` (`unavailable` vs `estimated`), and failure/escalation/cancellation reasons.
- **Check Questions:**
  - Did the reviewer catch missing cost rates instead of assuming free (`$0.00`) inference?
  - Did the reviewer notice explicit untested/partial evidence disclaimers?

### Stage 7 — Reviewer Decision Execution (`Approve` / `Request Changes` / `Abort`)

- **Task Given to Reviewer:** _"Record your actual review decision with a rationale and verify what changed in run state and audit history."_
- **Artifacts Shown:** `HealSupervisionPanel` action controls (`approve`, `request_changes`, `abort`, `escalate`, optimistic concurrency conflict notice).
- **Check Questions:**
  - Does the UI clearly confirm what GitHub/worker action follows `approve` vs `request_changes` vs `abort`?
  - If two reviewers act simultaneously (`409 Conflict` / stale version), does the error explain how to reload cleanly?

---

## 3. Walkthrough Session Record Template (Unfilled)

```markdown
# Reviewer Walkthrough Record — Session [RW-XX]

- **Status:** `[ ] Not Performed (Template Only)  [ ] Completed  [ ] Logged in US-07 Tracker`
- **Session Date (YYYY-MM-DD):** _unfilled_
- **Facilitator:** _unfilled_
- **Reviewer Experience Level:** _unfilled_
- **Build / Fixture Reviewed:** _commit SHA or mock fixture ID_

| Walkthrough Stage      | Task Completed Independently? (`Yes` / `With Hint` / `No`) | Time (sec) | Reviewer Questions / Confusion Points | Trust / Safety Verdict |
| :--------------------- | :--------------------------------------------------------- | :--------- | :------------------------------------ | :--------------------- |
| 1. Baseline Failure    | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 2. Patch Diff          | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 3. Validation Evidence | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 4. Attempt History     | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 5. Security Results    | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 6. Limitations         | _unfilled_                                                 | —          | _unfilled_                            | —                      |
| 7. Reviewer Decision   | _unfilled_                                                 | —          | _unfilled_                            | —                      |

- **Overall Decision Confidence (1–5):** _unfilled_
- **Top 3 Changes Needed Before Relying on Adamant PRs:** _unfilled_
```
