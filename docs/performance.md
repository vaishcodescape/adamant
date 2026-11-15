# Performance

## Local desktop orchestration

The local host schedules from SQLite and wakes on submission/completion/cancellation
or the next retry deadline; it does not poll GitHub or spin a model while idle.
Independent task reads use separate committed snapshots. Dependencies consume no
execution slots. The limits are four active tasks globally and two per repository
by default. Model/tool calls are bounded and timed, and model usage is audited.

Task worktrees are retained; no shared repository mirror has been implemented.
A parallel three-agent proposal costs additional model calls and worktree creation
compared with the single-agent repair path. Live latency, spend and fix-quality
improvements are unmeasured. Run the same evaluation commits before making claims.

The checklist below continues to govern the retained CI-healing path.

Time goes to installs, tests, model calls, and waiting on people — not to Hono
vs Fastify.

The run path needs the items below. Local mode, fingerprints, desktop
notifications, and parallel candidate patches are later.

## Run path

- Parse the CI log in code first (first error, `file:line`, test names). Do
  not send the raw dump to the model.
- Download only the failed jobs' logs.
- Push `adamant/{run_id}` **once**, after the sandbox passes — not on every
  attempt.
- Cap `diagnose_attempts`.
- While retrying, run only the failing tests; run the full suite once before
  merge. `focusTestCommand` turns the parsed test names into a run of just
  those tests for vitest, jest, mocha, `node --test` and pytest. A retry (and
  every `try_patch` of the fixer) runs that first; only when it passes does
  the full suite run, and only the full suite can say `pass`.
- Mint an installation token once per installation and reuse it from worker
  memory until shortly before it expires. A heal made five mints; the GitHub
  sync made one per repository per minute.
- Prefer a worktree at the failing SHA over `git clone` every run (a mirror
  can wait if it slows you down).
- Overlap waits on different hosts. The checkout (the repository) and the
  failed-job logs (the Actions API) are fetched together in `retrieveNode`.
- Pull the sandbox image when the worker boots, not when the first heal does
  (`warmSandboxImage`). A failed pull only means `docker run` pulls later.

## Targets (revise when we have timings)

| Measure                          | Target  |
| -------------------------------- | ------- |
| Job picked up after trigger      | < 1 s   |
| Verified fix, cloud (warm image) | < 3 min |

## Cloud loop

`graphile-worker` uses `LISTEN/NOTIFY`, so keep a worker running.

**Code:** one bare mirror per repo if you have time; per run `git fetch` +
`git worktree add --detach`. Evict unused mirrors when disk is low.

**Install cache:** one directory per repository under the workspace root
(`ADAMANT_SANDBOX_CACHE_ROOT`), mounted at `/adamant-cache` into the install
container only, with npm, pnpm, yarn and pip pointed at it. A warm install
reads from disk and the registry only confirms. It is scoped per repository
so one repository's install never reads what another's wrote, and a cache no
install has touched for `ADAMANT_SANDBOX_CACHE_MAX_AGE_DAYS` (14) is removed
when the worker boots. A lockfile-tagged image can still come later. Tests
run with the network off and without the mount.

### Model calls

Deep Agents with `@langchain/openai` (Responses API), `OPENAI_API_KEY` in the worker only.

- One model (`OPENAI_MODEL`, default GPT-6), effort `high` for the repair loop.
  Delegated read-only investigations use the same model and share the 40-call budget.
- Keep the prompt prefix stable (tools, system, repo). Put run IDs and log
  lines after it. `prompt_cache_key` is a digest of that prefix, so every
  step and attempt of a run lands on the same cache and nothing from the run
  itself is sent as the key.
- The legacy one-shot provider records `model.call` with `step`, `effort`,
  `durationMs` and `usage.{input,cached,output,reasoning}`. `cached` is the
  prompt-cache hit; a drop after a prompt change is the first thing to check.
  The primary Deep Agents repair records one `agent.run` event with `requests` and the same
  `usage` summed across parent, delegate, and summarization calls. Its cache key
  is a stable digest of the repair instructions. Tool outcomes and durations
  are `agent.tool` audit events; arguments contain sizes instead of code.
- One SDK client per key per process. Its connections stay open across runs.
- Edit with apply-patch / str-replace. Do not rewrite whole files.
- When the model asks for several tools, run them concurrently.

## Timings

Where a heal's time went is in the tables, per run:

| Step             | Where                                                          |
| ---------------- | -------------------------------------------------------------- |
| Each tool call   | `tool_invocations.started_at` / `finished_at`                  |
| Each model call  | `audit_events` `model.call` (`durationMs`, `usage`)            |
| Each agent run   | `audit_events` `agent.run` (`requests`, `durationMs`, `usage`) |
| Each sandbox run | `sandbox_results.started_at` / `finished_at` (install + test)  |

## Benchmark

To measure wall-clock duration and inspect where time was spent across stages,
sandbox executions, and model calls for a heal, run `scripts/heal-timings.mjs`:

```bash
# Latest run
DATABASE_URL="postgres://..." node scripts/heal-timings.mjs

# Specific run ID
DATABASE_URL="postgres://..." node scripts/heal-timings.mjs --run <run-id>
```

The script reports total run duration, candidate attempts count, per-stage
breakdowns (`retrieve`, `diagnose`, `plan`, `agent.run`, `sandbox`, `publish`),
individual sandbox attempt durations and exit codes, and model token usage.

## Later

Local mode (same `server/agent` on the developer's checkout; model calls
through the API). Failure fingerprints. `/adamant approve`. Parallel
candidate patches. A timing UI over the rows above. A lockfile-tagged image.
Cache eviction by disk pressure (today it is by age, at boot).

## Checklist for changes to the run path

Use this when reviewing worker, agent, or sandbox code. The
`performance-review` skill applies it.

- [ ] Failed-job logs only; parsed before the model
- [ ] Edits via apply-patch / str-replace
- [ ] Parallel tool results in one message
- [ ] Targeted tests during retries (the parser's `failingTests` reach the
      sandbox as `focus`; a new runner needs its flag in `focus.ts`)
- [ ] Push only after the sandbox passes
- [ ] No fresh `git clone` per run if a mirror already exists
- [ ] Independent waits (checkout and logs, rows that do not depend on each
      other) run together, not one after another
- [ ] A new step records how long it took (`model.call`, `sandbox_results`,
      `tool_invocations`)

### Deep Agents evaluation

The repair conversation retains exploration and sandbox feedback instead of
handing off to a separate fixer. It may delegate twice, and all model work
shares a 40-call budget per outer attempt. Patch trials still run failing tests
first and only push after independent full-suite validation. Re-run the same
broken commits before and after this change to measure verified fixes, wall
time, requests, token usage, and sandbox trials. Offline harness tests establish
control flow and safety gates; they do not establish a fix-quality improvement.
