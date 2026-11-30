# Phase 1 / US-03 — GitHub Administrator Permission Analysis & Workshop Kit

- **Status:** `Prepared — Ready for Workshop Execution` (no completed administrator workshop claimed)
- **Grounded Codebase References:** `server/worker/doctor.ts`, `server/worker/github.ts`, `server/api/webhooks/github.ts`, `server/api/routes/githubInstall.ts`, `server/worker/runs.ts`
- **Purpose:** Structured decision workshop and permission-card walkthrough for GitHub organization/repository administrators evaluating least-privilege risk before authorizing Adamant.

---

## 1. Current Verified Permission Baseline (As-Built Code)

Per `server/worker/doctor.ts` (`NEEDED`) and `docs/product.md`:

- **Permissions Checked Required by `doctor.ts`:**
  - `Contents: write` — fetch baseline SHAs, push repair commits exclusively to `adamant/{run_id}` (`server/worker/git.ts`), and support legacy merge paths where enabled.
  - `Pull requests: write` — inspect existing repair PRs, reconcile closed/open state, and create draft/review PRs.
  - `Actions: read` — list failed workflow runs/jobs and download failing job logs.
- **Webhook Subscriptions Checked / Used:** `workflow_run`, plus `pull_request`, `installation`, `installation_repositories`, and `ping`.
- **Policy Tension Highlighted for Admins (`D-02`):** While security/CD runs force `awaiting_hitl`, legacy CI paths in `server/worker/runs.ts` still reference `autoMerge()` fallback if an org installation has no overriding user rule. Administrators must state whether **zero auto-merge** (read+PR-only without merge execution) must be locked permanently.

---

## 2. Permission Cards (For Interactive Card-Sort Exercise)

### Card 1 — GitHub App Installation Scope

- **Question:** Organization-wide vs explicit per-team / single-account installation?
- **Current Behavior:** Installation metadata & permissions stored per `github_installation_id`; doctor inspects suspended flag and per-installation permission grants.
- **Admin Trade-off Discussion Prompts:**
  - What approval gates trigger before org admins accept updated App permission requests?
  - Are forks or archived repos strictly blocked from webhook heals?

### Card 2 — Repository Selection

- **Question:** _"All repositories"_ vs _"Only select repositories"_?
- **Least-Privilege Guidance:** MVP target is controlled small repositories; workshop card defaults strongly to **Only select repositories** with explicit opt-in via `installation_repositories`.
- **Prompts:** How should newly added repositories (`installation_repositories: added`) default (`enabled` vs manual opt-in via `repository_heal_settings`)?

### Card 3 — Fine-Grained Permissions (`Contents`, `PRs`, `Actions`, `Metadata`, `Checks`)

- **Card Prompts per Scope:**
  1. `Contents: write` — Acceptable if Git wrapper denies force flags (`DENIED_FLAGS` in `server/worker/git.ts`) and refspec stays hardcoded to `adamant/{run_id}`, or should branch protection enforce zero direct pushes to `main`?
  2. `Pull requests: write` — Acceptable strictly for opening/updating Adamant-authored repair PRs?
  3. `Actions: read` — Acceptable for downloading failed CI logs (with secret redaction on ingestion)?
  4. Unused high-risk scopes (`Administration`, `Secrets`, `Environments`, `Workflows`): Explicitly **None / Denied** (and verify CI workflow files remain protected in `bounded-patch-policy.ts`).

### Card 4 — Token Lifecycle

- **Current Code Facts (`server/worker/github.ts`):**
  - App private key signs short-lived JWTs to mint installation access tokens on demand.
  - Tokens remain in worker memory only with `TOKEN_REUSE_MARGIN_MS = 5 * 60_000` (5-minute pre-expiry refresh buffer); never returned to renderer, session storage, or database rows.
- **Admin Prompts:** Maximum acceptable in-memory token reuse margin? Requirement for process exit/cancellation token discard verification?

### Card 5 — Revocation & Incident Response

- **Triggers to Validate:**
  1. Admin clicks **Suspend** or **Uninstall** GitHub App on GitHub.
  2. Individual repository removed from installation.
  3. GitHub App private key rotated or webhook secret compromised.
- **Admin Prompts:** Within how many seconds/minutes must active or queued runs fail closed without retrying with stale cached installation tokens?

### Card 6 — Data Retention & Exposure Boundaries

- **Stored in Persistence:** Repo owner/name/defaultBranch, commit SHAs, delivery digests (`payloadDigest`), redacted triage errors, redacted patch diffs (`patchAttempts.patchDiff`), redacted PR bodies, sandbox commands & exit codes, anonymized/redacted `auditEvents` and `toolInvocations` (`{ bytes }`).
- **Not Stored in DB Tables Above:** Raw full repository tarballs across unrelated repos (mirrors on worker disk require `leftovers.ts` retention policy), raw unredacted tokens/keys (`server/shared/redact.ts`).
- **Admin Prompts:** Required TTL for mirror cleanups, archived run diffs/logs, and audit export expectations before external deletion?

### Card 7 — Least Privilege & Merge Boundary

- **Question:** If Foundation requires **"No MVP automatic merging"**, should the GitHub App architecture assume branch protection guarantees `Contents: write` cannot merge into `main` directly without human PR approval?
- **Verification Criteria:** Every admin card records: `Accept`, `Restrict`, `Require Org Control`, or `Reject`.

---

## 3. Admin Permission Matrix & Workshop Record Template

```markdown
# GitHub Admin Permission Workshop Record — Session [GA-XX]

- **Status:** `[ ] Completed  [ ] Signed Off  [ ] Logged in US-07 Tracker`
- **Date:** _unfilled_
- **Admin Role / Org Profile:** _unfilled_

| Card Topic                                                  | Admin Decision (`Approve` / `Restrict` / `Reject`) | Required Safeguards / Branch Protections | Conflict with Current Code? | Evidence Ref |
| :---------------------------------------------------------- | :------------------------------------------------- | :--------------------------------------- | :-------------------------- | :----------- |
| Installation Scope                                          | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Repository Selection                                        | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Permissions (`Contents:write`, `PRs:write`, `Actions:read`) | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Token Lifecycle                                             | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Revocation Behavior                                         | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Data Retention                                              | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
| Least Privilege / No Auto-Merge                             | _unfilled_                                         | _unfilled_                               | _unfilled_                  | `GA-XX`      |
```
