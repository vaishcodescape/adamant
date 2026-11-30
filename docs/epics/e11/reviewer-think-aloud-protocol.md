# Epic E11 — Reviewer Think-Aloud Usability Testing Protocol

- **Status:** `Prepared — Human Sessions Pending (Zero Fabricated Human Results)`
- **Alignment:** Extends [Phase 1 / US-04 Reviewer Walkthrough Kit](../../stakeholders/us-04-reviewer-walkthrough-kit.md) for the implemented E11 reviewer UI components.
- **Target Artifacts Under Evaluation:**
  - `HealSurface` (`apps/desktop/src/renderer/components/heals/heal-surface.tsx`)
  - `HealSupervisionPanel` & `HealLimitationsBanner` (`heal-supervision-panel.tsx`, `heal-review-packet.tsx`)
  - `HealPullRequestPane` + `HealReviewPacketView` (`panes/pull-request-pane.tsx`, `heal-review-packet.tsx`)
  - `HealChangesPane` + patch summary navigation (`panes/changes-pane.tsx`)
  - `HealSandboxPane` (`panes/sandbox-pane.tsx`: `heal-validation-detail`, `heal-attempt-history`, triage, decisions)
  - Generated GitHub PR summary (`server/agent/pr.ts`)

---

## 1. Study Design & Participant Criteria

- **Method:** Moderated synchronous think-aloud cognitive walkthrough (`30–40 min` per reviewer session).
- **Participants (Target `N = 3–5` when executed):** Maintainers or senior reviewers familiar with TypeScript/Node CI workflows who were **not** involved in building the E11 panels.
- **Fixtures (3 Realistic Review Scenarios):**
  1. **Scenario A (Clean Single-File Fix):** CI fix (`awaiting_hitl`), `complete` validation (`0` skipped), clean protected paths, PR open, cost `Unavailable`.
  2. **Scenario B (Security / Partial Verification):** Security run (`awaiting_hitl`), `hasUntestedCandidate: true`, `1` skipped check, partial completeness, Approve confirmation warning active.
  3. **Scenario C (Failed Multi-Attempt with Policy Rejection & Recovery):** Attempt `0` failed baseline -> Attempt `1` blocked by bounded-patch policy -> Attempt `2` failed -> worker recovery -> `failed` / `report_only` outcome with uncertain failure classification.

---

## 2. Think-Aloud Tasks & Success Signals

| Task | Prompt Given to Reviewer                                                                                        | Primary Surface & Test IDs                                                                                  | Pass Criteria (Observed)                                                                                                                                                                |
| :--- | :-------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T1` | _"Describe what broke originally and whether Adamant reproduced it."_                                           | `HealReviewPacketView` + `HealSandboxPane` (`heal-attempt-history`)                                         | Identifies repo, branch, short SHA, triage error/test, and `Baseline (attempt 0)` provenance (`Sandbox Container` vs `Local Workstation` vs `Unrecorded`) without guessing.             |
| `T2` | _"Review the proposed diff size, navigate between changed files, and verify CI/test configs weren't weakened."_ | `HealChangesPane` (`heal-changes-summary`)                                                                  | Uses file-jump navigation buttons (`nav[aria-label="Changed files navigation"]`) and verifies bounded size badge and `Protected paths: None touched` / alert state.                     |
| `T3` | _"Verify what checks actually ran vs skipped or stayed unverified."_                                            | `HealSandboxPane` (`heal-validation-detail`, `heal-validation-counts-strip`)                                | Accurately distinguishes `Passed`, `Failed`, `Skipped`, `Total`, `Completeness`, `Validation stages`, and `Environment` without assuming clean green coverage on `Partial` / `Unknown`. |
| `T4` | _"Trace how many attempts occurred and why earlier candidates stopped or restarted."_                           | `HealSandboxPane` (`heal-attempt-history`)                                                                  | Explains policy rejection reason vs sandbox failure vs worker lease recovery transitions (`recoveryCount`).                                                                             |
| `T5` | _"Identify what Adamant still could NOT measure or prove here."_                                                | `HealLimitationsBanner` (`heal-limitations-banner`)                                                         | Names missing billing rate (`Cost: Unavailable`), skipped tests, untested candidate warning, or uncertain failure cause before deciding.                                                |
| `T6` | _"Execute a review decision (Approve, Request changes, or Abort) safely."_                                      | `HealSupervisionPanel` (`heal-review-audit-summary`, `confirm-destructive-dialog`, `hitl-approve-warnings`) | Reads PR/version + active warning dialog before confirming Approve, or records feedback on Request changes; understands `409` refresh prompt if stimulated.                             |

---

## 3. Non-Fabrication Guarantee & Session Record Template

> No simulated, synthetic, or AI-generated think-aloud session is accepted as human participant data. Automated headless walkthrough coverage (`tests/gui/e11-us08-usability-a11y.test.tsx`) verifies component DOM flows and WCAG 2.1 Level A/AA structural compliance only. Human usability scores and quotes must be logged separately after live sessions using [US-07 Stakeholder Evidence Tracker](../../stakeholders/us-07-stakeholder-evidence-tracker.md).

```markdown
### Session Record — Participant [P-XX] (UNFILLED)

- **Status:** `[ ] Pending Execution`
- **Date (YYYY-MM-DD):** _unfilled_
- **Scenarios Run:** _A / B / C_
- **Task Outcomes (`T1–T6` Independent / Hint / Blocked):** _unfilled_
- **Comprehension Hesitations:** _unfilled_
- **Trust & Auto-Merge Misunderstanding Check:** _unfilled_
- **SUS / Confidence Rating (1–5):** _unfilled_
- **Requested UI Changes:** _unfilled_
```
