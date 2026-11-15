# Heal speed, CD healing and vulnerability fixes: MVP plan

Owner: Madhav. Planned for 12 working days, Mon Nov 16 to Tue Dec 1, 2026, shipped as 3 PRs (one per
MVP). All three reuse the existing heal pipeline; none adds a second repair engine.

| MVP                    | What works at the end                                                                                                                                                                                            | Not in the MVP                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1. Faster CI heals     | A passing fix runs the full suite once, lint and type failures get a fast check, and flaky failures stop before a model is paid                                                                                  | Parallel checks, fast lane, resumed CLI sessions                      |
| 2. CD healing          | A failed deploy workflow on the default branch is recognised. A broken build step gets a tested fix PR that always waits for review. A failed deploy step (secrets, provider) stops at once with a plain reason. | Deploys outside GitHub Actions (Vercel, Netlify), Docker image builds |
| 3. Vulnerability fixes | npm and pnpm lockfiles are scanned daily against OSV. Critical and high findings with a fixed version get a tested upgrade PR. The app lists findings.                                                           | Other ecosystems, code scanning, AI summaries                         |

## How the three fit together

Three triggers feed one pipeline. Nothing ships unless the sandbox's full validation passes.

1. **Trigger**: a CI failure (failed Actions run on the default branch, exists today), a failed deploy
   (run kind `cd`, MVP 2), or a vulnerable package with a fix (run kind `security`, MVP 3).
2. **Retrieve and triage**: reproduce the failure first, so flaky ones stop here (1.4); deploy steps
   that need secrets stop here (2.2).
3. **Make a candidate**: security runs test the upgrade diff before any model is called; CI and CD runs
   use the repair agent, with quick checks (1.2, 1.3).
4. **Sandbox**: the full validation, once. The only step that can say `pass`.
5. **Pull request**: CI merges or waits for review, per repo setting; CD and security always wait for
   review (2.4, 3.4).

Rules that do not change: only the outer full run (`sandboxNode`) can say `pass` and write the
`sandbox_results` row the merge gate reads; the patch policy still refuses test and CI edits; the
branch is pushed once, after the pass; merge-conflict repair keeps working.

## MVP 1: Faster CI heals

Today the API agent's `try_patch` runs the full validation on every try, and the outer sandbox step
runs it again on the same patch. Lint, `tsc` and build failures have no test names, so they get no
fast check at all. Step 0 is shared groundwork that MVP 2 and 3 also need.

| Step                                             | What changes                                                                                                                                                                   | Files                                                                                                                           | Done when                                                                                | Day |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --- |
| 0. Run kind                                      | A `kind` column on `runs`: `ci`, `cd`, `security` or `conflict`, default `ci`. Shown as a badge on each heal in the app.                                                       | `server/db/schema/runs.ts` + migration; `packages/contract`; `apps/desktop/src/renderer/components/heals/heal-status-badge.tsx` | Existing heals show `ci`, conflict repairs show `conflict`.                              | 1   |
| 1.1 Baseline                                     | A test repo with 4 broken commits (type error, lint error, failing test, flaky test) and a script that sums each heal's stage times from `audit_events` and `sandbox_results`. | new `scripts/heal-timings.mjs`                                                                                                  | One command prints time per stage, attempts and verdict. Before-numbers saved in the PR. | 1   |
| 1.2 One full suite per candidate                 | `try_patch` runs only the quick check (focused tests plus the failed CI steps). The full suite runs once, in the outer sandbox step.                                           | `server/agent/repair-tools.ts`; `server/worker/sandbox-provider.ts` (new `quickCheck`); `server/agent/deps.ts`                  | A test proves a first-try pass runs the full suite exactly once.                         | 2   |
| 1.3 Fast check for lint, type and build failures | When the log names no tests, `check()` re-runs the failed CI step commands instead of returning nothing, so the CLI agent gets its between-turns check for these failures too. | `sandbox-provider.ts` `check()`; `server/agent/providers/cli-repair.ts`; `server/worker/failed-steps.ts`                        | The type-error case shows a quick check (`run.agent_tried`) before the outer validation. | 3   |
| 1.4 Reproduce before repairing                   | Run the failed check on the unchanged code first. If it passes, end the heal as "could not reproduce" with no PR and no model cost; if it fails, give its output to the agent. | `server/agent/nodes.ts` `retrieveNode`; `sandbox-provider.ts` (new `reproduce`); `server/agent/public-errors.ts`                | The flaky case ends with that reason and zero repair attempts.                           | 4   |

PR 1 holds steps 0 to 1.4, with before-and-after timings from 1.1 in its description.

## MVP 2: CD healing

Any failed Actions run on the default branch already queues a heal, and that includes deploy
workflows. What is missing is telling a deploy apart, stopping early when the code is not the
problem, and never merging a deploy fix on its own.

What happens today when a deploy fails: the heal pays the model for a fix first. Then the sandbox
finds that the failed step uses a deploy action or needs `secrets.` and cannot be re-run
(`server/worker/failed-steps.ts`). That comes back as a sandbox `error`, which `sandboxNode` reads as
"Docker is down", so the heal is parked to retry later. Step 2.2 fixes this for CI heals too.

MVP scope: deploys that run inside GitHub Actions. A failure in a build step (a broken
`npm run build`, a type error, a failing migration check) is fixed and tested. A failure in the deploy
step itself (auth, quota, provider outage) is reported and left to a person.

| Step                              | What changes                                                                                                                                                                                                                                                | Files                                                                                                                                              | Done when                                                                       | Day |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --- |
| 2.1 Spot failed deploys           | During retrieve, mark the run `cd` when the failed job declares an `environment:`, or the workflow file or name contains deploy, release or publish.                                                                                                        | `server/worker/failed-steps.ts` (return the job's environment); `server/agent/nodes.ts` `retrieveNode`; run store                                  | A failing deploy workflow in the test repo shows a CD badge.                    | 5   |
| 2.2 Stop unfixable failures early | Load the failed steps before any model call. If every failed step is one the sandbox cannot run, end the heal with a plain reason and the first error line. No model call, no PR, no Docker wait.                                                           | `nodes.ts` `retrieveNode`; `server/worker/sandbox-provider.ts` (expose the failed checks); `server/agent/deps.ts`; `server/agent/public-errors.ts` | A deploy that fails on a `secrets.` step ends in seconds with zero model calls. | 5   |
| 2.3 Heal the build steps          | A re-runnable failed step heals like CI. The agent's instructions say this is a deploy and its config and secrets are off-limits. The patch policy refuses deploy config the sandbox cannot test (`Dockerfile`, `vercel.json`, `netlify.toml`, `fly.toml`). | `server/agent/deep.ts`; `server/agent/providers/cli-repair.ts`; `server/agent/patch-policy.ts`                                                     | A deploy that fails on `npm run build` gets a passing fix PR.                   | 6   |
| 2.4 Always wait for review        | A `cd` run never merges on its own, whatever the repo's merge setting. The PR title starts with "Fix deploy:" and the body names the workflow and environment.                                                                                              | `nodes.ts` `mergePrNode` (or the `autoMerge` check in `server/worker/providers.ts`); `server/agent/pr.ts`                                          | A test proves a `cd` run waits for review with auto-merge on.                   | 6   |
| 2.5 Confirm the next deploy       | After the fix PR merges, the next run of the same deploy workflow is recorded on the heal as "deploy recovered" or "deploy still failing".                                                                                                                  | `server/api/services/webhookService.ts` `handleWorkflowRun` (it ignores successes today); webhook store; heal timeline labels                      | The heal timeline shows the next deploy's result.                               | 7   |

PR 2 holds steps 2.1 to 2.5.

## MVP 3: Vulnerability fixes

Adamant reads each repo's npm and pnpm lockfiles, checks every package against
[OSV.dev](https://osv.dev), and sends critical and high findings that have a fixed version through
the heal pipeline. Repository code never runs during a scan, and no new GitHub App permission is
needed.

The fix path copies merge-conflict repair: `sync.ts` queues the run with a typed payload;
`git-provider.ts` `getFailureLogs()` returns a written description of the problem (needed because
`retrieveNode` ends any run whose log is empty); `providers.ts` wraps the sandbox with one extra check.
The upgrade goes in as the run's `untestedCandidate` (`server/worker/index.ts`), which `patchNode`
tests before calling any model.

| Step                                 | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Files                                                                                                                                                                                     | Done when                                                                                                                      | Day   |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----- |
| 3.1 Lockfile reader                  | Turn `package-lock.json` and `pnpm-lock.yaml` into package, version, direct or transitive, dev or production. Read through the GitHub contents API at the default branch head, so no checkout.                                                                                                                                                                                                                                                                                    | new `server/security/lockfiles.ts`                                                                                                                                                        | Fixture tests pass for npm lockfile v2 and v3 and pnpm v6 and v9, including a pnpm workspace.                                  | 8     |
| 3.2 OSV lookup                       | Batch-query OSV, read each advisory's affected ranges, pick the lowest fixed version above the installed one. No clear fix means report only. A failed lookup marks the scan incomplete, never clean.                                                                                                                                                                                                                                                                             | new `server/security/osv.ts`                                                                                                                                                              | Offline tests with a mocked fetch cover a hit, a miss, no fix, and OSV down.                                                   | 8–9   |
| 3.3 Findings and daily scan          | One `security_findings` table: repo, package, installed version, advisory id and CVE aliases, severity, fixed version, status (open, fixing, fixed, ignored), linked run, first and last seen. A `security_scan` job runs daily per repo and on demand.                                                                                                                                                                                                                           | new `server/db/schema/security.ts` + migration; `server/worker/index.ts`; new `server/security/scan.ts`                                                                                   | Scanning the same commit twice changes nothing.                                                                                | 9     |
| 3.4 Fix PR through the heal pipeline | Run the repo's package manager in the install container to move the package to the fixed version and capture the diff. Queue a `security` run with a `vulnerabilityRepair` payload and that diff as its first candidate. The sandbox wrapper fails if the vulnerable version is still in the lockfile, then runs the full validation. If tests break, the repair agent fixes the code. Always review, 3 attempts, skips 1.4 and 2.2. One PR per package, at most 3 open per repo. | `packages/contract` (`VulnerabilityRepairSchema`); `server/worker/sync.ts`; `server/worker/git-provider.ts`; `server/worker/providers.ts`; `server/worker/index.ts`; `server/agent/pr.ts` | A test repo with a known-vulnerable package gets a passing PR that removes it, and the finding turns fixed when the PR merges. | 10–11 |
| 3.5 Findings in the app              | `GET /repositories/:id/vulnerabilities` and `POST …/:findingId/fix`. A Security section in the repository view lists findings by severity, with a Fix button and a link to the heal.                                                                                                                                                                                                                                                                                              | new `server/api/routes/security.ts`; `packages/contract`; new `apps/desktop/src/renderer/components/security/`; desktop IPC                                                               | Clicking Fix starts a heal that appears in the Heals list.                                                                     | 12    |

PR 3 holds steps 3.1 to 3.5, plus a new `tests/security/` folder added to the `test` scripts (they
list test folders by name).

## Build order

MVP 1 goes first because MVP 2 and 3 run through its sandbox changes. Each MVP ends in one PR, merged
before the next starts.

| Days                  | Steps                             | PR                 |
| --------------------- | --------------------------------- | ------------------ |
| 1 (Nov 16)            | 0, 1.1                            |                    |
| 2–4 (Nov 17–19)       | 1.2, 1.3, 1.4                     | PR 1 merged Nov 19 |
| 5–7 (Nov 20–24)       | 2.1 to 2.5                        | PR 2 merged Nov 24 |
| 8–12 (Nov 25 – Dec 1) | 3.1 to 3.5, benchmark rerun, demo | PR 3 merged Dec 1  |

Each day ends with the step's tests passing and one real heal on the test repo. The 1.1 timing script
is re-run before each PR, and its numbers go in the PR description.

## Not in the MVP

| Later item                                                                                   | Why it waits                                                                |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Attempt history for retries; project guidance (`AGENTS.md`, `CONTRIBUTING.md`) in the prompt | Small quality gains, about 1 day each; first pick-up after the MVPs         |
| Better failure context (more files, one excerpt per error)                                   | Needs careful prompt work and its own benchmark cases                       |
| Fast lane (autofix commands with no model) and parallel checks                               | Most work and most risk for the gain                                        |
| Resuming the CLI session on retry                                                            | Only saves time on second attempts                                          |
| CD for deploys outside GitHub Actions                                                        | Their logs need each provider's API token                                   |
| Verifying Docker image builds                                                                | The sandbox runs inside Docker and cannot build images today                |
| Yarn, Python, Go and Rust lockfiles; Dependabot alerts                                       | Start with npm and pnpm; the reader is built so other formats plug in later |
| Code scanning (Semgrep) and AI summaries of advisories                                       | Separate feature; dependency fixes come first                               |
| Per-repo settings for scanning and auto-fix level                                            | Fixed defaults are enough for the MVP                                       |

## Risks

- Skipping the full suite inside `try_patch` lets the agent believe a fix works when another test
  breaks. The outer full run is unchanged and still the only gate.
- "Could not reproduce" can be wrong when the sandbox differs from CI. It only stops a heal when the
  exact failed step passes, and the reason says so.
- A missed deploy heals like CI and could auto-merge, so the test repo covers one workflow of each
  kind, and repos with deploy workflows keep manual merge until detection is proven.
- An upgrade can move many transitive packages. One PR per package, at most 3 open per repo, manual
  review.
- OSV can be slow or down. Cache for 24 hours, retry, and mark the scan incomplete instead of clean.

## Open questions for the team lead

- Is GitHub Actions-only CD enough for the MVP, or is Vercel or another provider needed now?
- May a deploy fix ever merge on its own? (The plan says always review.)
- May the agent edit deploy config such as `Dockerfile` or `vercel.json`? (The plan says no.)
- Is dependency scanning enough for "vulnerability analysis", or is code scanning expected too?
- Which repo holds the shared test cases (4 CI failures, 2 deploy failures, 1 vulnerable package)?
