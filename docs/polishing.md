# Adamant polishing workflow

Use this runbook to turn a working build into a dependable desktop product. Run one bounded
cycle at a time. Improve existing behavior; route new capabilities into separate feature work.
The goal is a user who can understand what happened, recover from a failure, and trust the result.

## 1. Establish the build and the scope

Record the branch, commit, worktree status, OS/architecture, Node/pnpm/Electron versions, and
whether this is a development or packaged build. Name the journey being polished and its
observable acceptance criteria before editing. Preserve unrelated work and running sessions.
Branch from the intended integration base; do not assume a local stacked branch is merged.

Read `.agents/skills/AGENTS.md`, `CONTRIBUTING.md`, and the relevant code. Treat architecture docs
as claims to check against the checkout. Keep desktop task execution and the API/worker healer
separate in findings: a pass in one does not establish a pass in the other.

Use a disposable repository and dedicated test account/database for destructive or agentic
scenarios. Inspect the queue before starting a worker: it can execute existing jobs. Never
reset the user's app state, delete queue entries, publish patches, merge PRs, or force a real
sleep/reboot as an incidental polish check. Use existing authorization for such actions when
it specifically covers the test. Redact secrets and private data from evidence.

## 2. Walk the product before changing it

Run the chosen journey in the real Electron app. A browser preview can check layout and copy;
it cannot verify IPC, CLI execution, native menus, notifications, PTYs or power behavior.
Capture the initial state, the action, the result and a screenshot or redacted log. Check the
unhappy path as deliberately as the successful path.

| Pass              | Journey and states                                                                                                                        | Acceptance evidence                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use         | Clean profile, sign in, cancel sign in, expired session, install GitHub App, no repositories, reconnect                                   | A user can reach a real repository or understand the next action; no sample fallback or endless spinner                                                                                      |
| Core healing      | Failed CI → diagnosis → patch → sandbox → review; failed sandbox, cancellation, process restart                                           | Timeline matches persisted state; cancellation survives late results; publication requires sandbox success                                                                                   |
| Local workflows   | Submit/re-submit, committed-SHA isolation, dependency joins, cancellation with late results, host crash/restart, event/result restoration | No duplicate workflow submission or concurrent task claims; dependencies join correctly; interrupted retries are bounded and visible; use CLI/IPC fixtures when there is no renderer control |
| Providers         | Codex, Claude Code, Cursor; missing CLI, signed out, invalid model, partial output, timeout                                               | Selected runnable provider/model is used; setup guidance is actionable; desktop subscription path never silently switches to API billing                                                     |
| Limits            | Selected provider limited, fallback succeeds, hold chosen, every candidate limited, app restarts during wait                              | Explain active provider and retry/reset time; preserve the task; bounded retries; no busy loop or concurrent duplicate claims; pending cooldown survives the relevant host restart           |
| Workspace         | Add/switch folder and worktree, open diff/terminal, draft/send/cancel prompt, switch tabs                                                 | Work stays scoped to the selected workspace; controls accurately describe capabilities; queued does not imply running                                                                        |
| Recovery          | Network/API loss, stream disconnect, worker unavailable, Docker unavailable, malformed IPC, database unavailable                          | Useful safe message, stable state, recovery action, no internal endpoint or credential exposure; address remains in Settings → Connection only                                               |
| Presentation      | Light/dark, narrow window, long names/paths, empty/loading/error/success states, dialogs and menus                                        | No clipping or hidden actions; consistent spacing/type/copy; stable focus and scroll; authentic before/after screenshots                                                                     |
| Accessibility     | Keyboard traversal, arrows/Space/Escape, focus restoration, zoom, reduced motion, screen reader labels                                    | Every action is reachable and named; focus remains visible; no keyboard trap; statuses have text and sufficient contrast                                                                     |
| Desktop lifecycle | Launch/quit/relaunch, minimize/tray, window crash, sleep/wake/unlock, GPU switch                                                          | No orphan child processes or awake hold; state restores correctly; stream reconnects; restart-required setting is accurate                                                                   |
| Packaging         | Fresh install, first launch, CLI discovery, native terminal/resources, relaunch and uninstall on target OS                                | Native package launches without dev servers unless intentionally configured for an external service; expected files are present; data handling is documented                                 |

For a release candidate run every applicable row. For a small change run its affected rows and
the shared smoke path: launch → sign in → repository → heal details → settings → quit.
Do not rerun a live heal for a copy-only change. Screen captures document a UI; they do not prove
backend execution. Use repeatable fixtures for errors/limits and at least one real CLI execution
per supported provider before claiming end-to-end provider support. Restart recovery can repeat
interrupted external execution: verify bounded, visible retries and no duplicate durable outcomes;
do not promise exactly-once provider execution.

## 3. Triage an evidence-backed backlog

One finding per record. Use this template in the cycle report:

```text
ID / title:
Severity: P0 | P1 | P2 | P3
Journey / OS / build / commit:
Preconditions and exact reproduction:
Expected / observed:
Evidence: screenshot, test failure or redacted log
User impact / affected scope:
Proposed correction / acceptance criteria:
Status: observed | confirmed | fixing | verified | blocked | deferred
Verification method and result:
```

- **P0:** data loss, secret exposure, unauthorized execution or publication. Stop the affected
  release path and contain it before proceeding.
- **P1:** a promised core journey cannot complete, cancellation/recovery is wrong, or the UI
  reports success for work it did not do. Fix before releasing that journey.
- **P2:** recoverable friction, confusing messages, keyboard/layout defects, or measurable
  performance regression. Prioritize by reach and frequency.
- **P3:** cosmetic consistency with no blocked action. Bundle only closely related fixes.

Rank confirmed findings by severity, then reach/frequency, then effort. Mark suspected issues
as observed until reproduced. A missing feature is a feature gap: either explicitly defer it
and keep the UI honest, or plan it separately; do not bury it in a polish patch.

## 4. Fix one coherent batch

Select a small batch with one user outcome. Write the expected before/after behavior. Follow
the existing tokens and shared components; avoid unrelated redesigns, dependencies or broad
refactors. For placement/navigation/state design, show a small canvas before implementing.
A wording-only correction does not need a mockup.

Apply the relevant repo skills for IPC, agent tools and performance. Add regression coverage
for behavior defects (limits, retries, state transitions, cancellation and error boundaries).
For reversible copy/spacing changes, use visual verification rather than tests that repeat
literal markup. Reproduce a behavioral bug before fixing it and demonstrate that the relevant
check fails before and passes after where practical.

## 5. Verify behavior, then the build

Run focused checks during development. At the end of a code batch run the repository checks,
with the test suite separated from builds to avoid resource contention:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm format:check
```

Use CI's exact commands as the source of truth if they change. Schema changes also need the
migration/schema check in `.github/workflows/ci.yaml` and migration rehearsal on a disposable
database. Do not run migrations against a user's database merely to validate a polish patch.
For documentation-only batches, check formatting, links and command accuracy; do not claim
runtime verification from those checks.

Record every command, exit status and evidence location. If a test fails, preserve the first
failure and diagnose it. A passing rerun does not erase a flaky test: report both results and
track the instability if it can affect the release gate.

Recheck the affected real Electron journey after the patch. For run-path work, compare the same
fixture before and after: queue wait, provider startup/time to first output, execution time,
sandbox install/test time and retry count. For desktop performance, record idle and active CPU,
RSS/process count and cold/warm launch on the same machine. Check idle after activity stops and
repeat launch/close cycles for leaks. Label cold vs warm caches and API wait vs local work.
Existing performance targets are hypotheses, not measured baselines. Investigate repeatable
regressions; do not invent universal memory or timing budgets without measurements.

macOS and Windows need separate evidence. Record exact versions/architectures, keyboard
modifiers, paths with spaces, provider discovery, shutdown and native packaging. An untested
platform is **not verified**, never implicitly green. Real sleep/wake is a manual check, not
proven by dispatching a synthetic event. Coordinate it with the user so ongoing work is safe.

## 6. Review and close the cycle

Review only the batch's diff against its actual base. Check correctness, security boundaries,
state recovery, accessibility and performance implications. Use a fresh reviewer for material
runtime changes when available; do not mistake self-review for an independent review. Keep
publication and merging within the user's authorization and repository review rules.

A cycle is complete when each selected finding is verified or explicitly blocked/deferred with
a reason, checks are recorded, and before/after evidence is linked. Report unresolved P0/P1s
first. Preserve findings outside the batch for the next cycle. Do not declare the product
polished because a single screen or the automated suite passed.

A release candidate additionally requires no unresolved P0/P1 in the advertised scope, all
applicable matrix rows verified on every advertised platform, a clean install/package smoke,
and explicit disposition of remaining P2/P3s. If a core feature is deferred, change its visible
promise before treating it as outside the release scope.

## First cycle for this checkout

These are inspection seeds, not a completed product audit (2026-11-12):

1. **Align claims with behavior.** `scripts/dev.mjs` starts API/worker services, while
   `.agents/skills/AGENTS.md` says Electron does not launch them. Some performance docs still
   describe SQLite and an OpenAI-only model path. Trace the current implementations and update
   each statement to describe the relevant path precisely.
2. **Check the workspace promise.** `workspace-agent-composer.tsx` explicitly queues messages
   while execution is unavailable. Confirm the resting UI makes this clear. Decide the release
   scope before planning a runner as separate feature work.
3. **Prove provider recovery.** Exercise fallback/hold/all-limited behavior, CLI authentication
   failures and restart during cooldown. Prior session notes are leads, not current evidence.
4. **Close native gaps.** Verify connection wording in the Electron menus, real sleep/wake,
   and packaged startup. Plan a Windows run; macOS results cannot close that gate.

## Ready-to-use agent instruction

> Run one Adamant polishing cycle using docs/polishing.md. Start with the first-cycle seeds
> and the launch → repository → heal-details journey. Inspect the current branch and preserve
> unrelated work. Reproduce and rank findings before editing, then fix the highest-impact
> coherent batch within existing feature scope. Use disposable fixtures for provider, queue,
> database and sandbox scenarios. Do not publish, merge, delete user data or run real repository
> heals without authorization covering that action. Verify the affected Electron flow, run the
> applicable checks, and report evidence, untested platforms and remaining blockers. Record
> feature gaps separately rather than expanding the polish batch into new architecture.
