# Adamant — Project Completion Roadmap

- **Generated:** `2026-12-01`
- **Status:** This document describes what must be done to reach project completion from the current state.
- **Current state:** `origin/main` @ `55719cfd`; 4 PRs open and merge-ready (`#190`, `#195`, `#196`, `#197`); audit suite complete.

> **Integration update (`2026-12-01`, after this audit):** `#195` (`d382646`), `#196` (`a796662`), `#190` (`171e4ba`), and `#197` (`82eec12`) have since merged into `main`. `#190` merged after commit `9e6b274`, which moved its E7 `US-08` GitHub outage test from an `http://127.0.0.1` API base to an `https` one, because E10 (`#195`) rejects non-`https` API URLs. Merge states below are updated; all other evidence is as audited.

---

## Priority 1 — Immediate (This Week)

### P1-A: Merge All 4 Ready PRs — ✅ Done (`2026-12-01`)

The following PRs are `CLEAN`, CI-passing, and independently reviewed. Merge in order:

| Step | PR   | Branch                                   | CI Run           | Action    |
| ---- | ---- | ---------------------------------------- | ---------------- | --------- |
| 1    | #190 | `feat/e7-chaos-recovery-resilience`      | `46489633595` ✅ | ✅ Merged |
| 2    | #195 | `feat/e10-github-app-security-hardening` | `46471328494` ✅ | ✅ Merged |
| 3    | #196 | `feat/e11-reviewer-experience`           | `46484897511` ✅ | ✅ Merged |
| 4    | #197 | `docs/roadmap-ledger-final-audit`        | `46491462832` ✅ | ✅ Merged |

> [!IMPORTANT]
> Do not merge out of order. #190 (E7) → #195 (E10) → #196 (E11) → #197 (Ledger).
> Actual order: #195 → #196 → #190 → #197. #190 merged last of the three because its E7 `US-08` test needed an `https` API base to pass with #195's URL validation (`9e6b274`).
> Do not auto-merge. Each requires one human approving review per `adamant-protocols.json`.

### P1-B: Execute Minimum Viable Stakeholder Sessions

These cannot be done by an AI agent. Assign team members:

| Session                              | Responsible          | Time Required  | Deliverable                                      |
| ------------------------------------ | -------------------- | -------------- | ------------------------------------------------ |
| US-01 Maintainer interview           | Team lead            | 30–45 min      | Completed interview record (from guide template) |
| US-02 Contributor interview          | Any team contributor | 20–30 min      | Completed interview record                       |
| US-06 Instructor clarification brief | Team lead            | 10 min         | Submit brief; record response date               |
| E11 US-08 Think-aloud sessions (×3)  | UX lead              | 45–60 min each | Completed think-aloud records per protocol       |

---

## Priority 2 — Before Final Submission

### P2-A: Populate Stakeholder Evidence Tracker (US-07)

After executing P1-B sessions, populate `docs/stakeholders/us-07-stakeholder-evidence-tracker.md` with:

- Session dates
- Participant roles (anonymized if needed)
- Key findings and quotes
- Actions taken

### P2-B: Optionally Execute Remaining Stakeholder Sessions

| Session                                | Priority |
| -------------------------------------- | -------- |
| US-03 GitHub admin permission workshop | Medium   |
| US-04 Reviewer walkthrough             | Medium   |
| US-05 Team contract workshop           | Low      |

### P2-C: Address Working Tree Unstaged Files

The main workspace (`D:\self-healing-api`) has 40+ modified/untracked files not on any CI-visible branch. Decide:

- **Option A:** Create a new branch, commit them, open a PR. (If they represent valid future work.)
- **Option B:** Stash or discard if they are superseded by merged Epic work.
- **Do not** leave them uncommitted at project submission time.

### P2-D: Document M3-3 Phase B+D Status

Add a clear note to `docs/m3-3-security-healing-integration-plan.md` recording the current implementation status:

- Phases A, C, E, F: ✅ Implemented
- Phase B (`scanSourceCode()` in `securityScanStep`): ❌ Not yet implemented
- Phase D (`POST /code-vulnerabilities/:id/fix` route): ❌ Not yet implemented

This ensures the submission is honest about the gap.

---

## Priority 3 — Engineering Improvements (If Time Permits)

### P3-A: Implement M3-3 Phase B — `scanSourceCode()` Integration

**Effort:** Medium (2–3 days)
**Impact:** Enables live CWE-22 code vulnerability detection in the scheduled `security_scan` worker job.

```
server/security/scan.ts → securityScanStep()
  → NEW: scanSourceCode(repo) at headSha
  → NEW: upsertCodeFinding() for high-confidence findings
```

Follow `docs/m3-3-security-healing-integration-plan.md` §Phase B exactly.

### P3-B: Implement M3-3 Phase D — API Route

**Effort:** Medium (1–2 days)
**Impact:** Enables the Fix button in the security panel to trigger CWE-22 healing.

```
server/api/routes/security.ts
  → POST /repositories/:id/code-vulnerabilities/:findingId/fix
  → Auth + finding validation + idempotency + createQueuedRun
```

### P3-C: Docker Container Resource Limits

**Effort:** Low (1 hour)
**Impact:** Prevents resource exhaustion from runaway sandbox containers.

```typescript
// In docker-sandbox.ts, add to dockerArgs:
dockerArgs.push('--memory', '2g', '--cpus', '2', '--pids-limit', '512')
```

### P3-D: Flaky Test Stabilization

**Effort:** Low (2–4 hours)
**Impact:** Removes the need for `gh run rerun --failed` on `auth-db.test.ts:687`.

Approach: Add `--test-reporter=tap --test-retry=2` to `auth-db.test.ts` or use a Postgres advisory lock in `upsertOAuthIdentity`.

---

## Priority 4 — Deferred (Post-Submission)

| Item                                            | Why Deferred                             |
| ----------------------------------------------- | ---------------------------------------- |
| M3-3 Phase E (OSV `markFindingFixed` lifecycle) | Dependent on Phase B/D first             |
| Python, Go, Rust repair engines                 | Out of scope per MVP plan                |
| Live LLM pass@k benchmark                       | Requires paid API key + held-out dataset |
| Per-repo `.adamant.yml`                         | Product "Later" roadmap item             |
| OpenAPI spec generation                         | Nice-to-have; routes documented inline   |
| Repository mirror per-repo                      | Performance "Later" item                 |
| Parallel candidate patches                      | Product "Later" item                     |
| Sprint/Scrum artifact production                | Only if explicitly required by course    |

---

## Completion Checklist

### Mandatory for Project Completion

- [x] PR #190 merged
- [x] PR #195 merged
- [x] PR #196 merged
- [x] PR #197 merged
- [ ] ≥1 maintainer interview executed (US-01)
- [ ] ≥1 contributor interview executed (US-02)
- [ ] Instructor clarification brief submitted (US-06)
- [ ] ≥3 think-aloud usability sessions executed (E11 US-08)
- [ ] Stakeholder evidence tracker populated (US-07)
- [ ] Working tree unstaged files resolved (branch or discard)
- [ ] M3-3 Phase B+D gap clearly documented in submission

### Strongly Recommended

- [ ] US-03 admin permission workshop
- [ ] US-04 reviewer walkthrough session
- [ ] US-05 team contract workshop
- [ ] M3-3 Phase B implementation
- [ ] M3-3 Phase D implementation
- [ ] Docker container resource limits added

### Optional

- [ ] OpenAPI spec
- [ ] Registry allowlist in sandbox install phase
- [ ] Flaky test stabilization
- [ ] Sprint/Scrum artifact document

---

## Final State After Completion

```
origin/main
  ├── E6: US-08 durable recovery, US-10 supervision, US-11 eval, US-12 security demo    [MERGED]
  ├── Phase 0+1: Baseline audit + stakeholder kits                                      [MERGED]
  ├── E8: Observability pipeline + dashboard                                            [MERGED]
  ├── E9: Repair quality + adversarial eval framework                                   [MERGED]
  ├── Fixes: oracle crash, heal settlement, desktop agent gates                         [MERGED]
  ├── E7: Chaos & recovery resilience tests                                             [MERGED]
  ├── E10: GitHub App security hardening                                                [MERGED]
  ├── E11: Reviewer experience + HITL UX + WCAG A/AA                                    [MERGED]
  └── Roadmap: Phase 7 final cross-epic audit                                           [MERGED]
```

**Test counts after all merges:** ~2,900+ tests, 37+ GUI, 16 system, 9 NFR — all expected to pass CI. Measured on `2026-12-01` on the combined `main` + `#190` + `#195` + `#196` branch (macOS): `pnpm test` `2,910/2,913` (`0` fail, `3` skips), `test:gui` `37/37`, and `test:system`, `test:nfr`, `test:desktop`, `test:mocha` all passing.
