# Architecture

Adamant repairs a repo on a working branch, proves the change in a sealed
container, opens a pull request, and **merges that PR**. It does not wait
for a human.

The product is a hosted backend plus a CLI that stays connected to it.
Work list: [tasks.md](tasks.md). Tables: [database.md](database.md).

```mermaid
flowchart TB
  subgraph github [GitHub]
    App[Adamant App installed on repo]
  end

  subgraph hosted [Hosted backend]
    Api[API]
    Worker[Worker]
    Pg[(PostgreSQL)]
    Box[Sandbox]
  end

  subgraph laptop [Laptop]
    Cli[adamant CLI]
  end

  App -->|workflow_run + pull_request HMAC| Api
  Cli -->|HTTPS session GET /runs /activity SSE| Api
  Api --> Pg
  Worker --> Pg
  Worker --> GitHub[git / PRs / merge]
  Worker --> Box
```

The API authenticates and ACKs. It does **not** run models or Docker. Workers
**import** `server/agent`. There is no `/agent` HTTP route.

## Now vs later

| Now                                                                       | Later                                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Hosted App + worker, CLI attached to that API, sandbox, merge our heal PR | Electron Heal, OAuth, HITL, agent-on-checkout, fingerprints |

Auth today: webhook HMAC for GitHub, and a session for the CLI and
`POST /runs`, from `/login` (GitHub OAuth, below). For scripts,
`pnpm --filter @adamant/server session:create` adds a `sessions` row and
prints its token once.

## Two surfaces

### GitHub App (plugin)

Installed on the eval repo. The **hosted** API and worker stay up. GitHub
sends webhooks to that origin. We do **not** poll. Compose on a laptop is
only for developing the backend.

| Event                             | We do                                                                                                     |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `workflow_run` failed             | On the default branch of the bound repo only: insert `queued` run, enqueue `graph_step`                   |
| `pull_request` closed + merged    | If `pr_number` matches a run → `merged`. Else keep the delivery (`run_id` null) for the CLI               |
| `ping` / `installation`           | Store delivery; upsert `installations` / `repo_bindings`                                                  |
| `installation_repositories` added | Store the delivery; upsert the installation and the added repositories. No heal. `removed` is not applied |

A merge never starts a heal. Red CI does.

Webhook URL: `https://<hosted>/webhooks/github`. Smee or ngrok only when
the API is not hosted yet.

### CLI

The `adamant` terminal (`tui/`) on the laptop, **always pointed at the hosted API**
(`ADAMANT_API_URL` + `ADAMANT_SESSION`). It follows the feed from launch
(SSE, reconnect on drop; history from before launch is skipped) and its own
coding agent works on the local checkout. Closing the CLI does not stop heals.

The graph writes `run.retrieved`, `run.reproduced` or `run.not_reproduced`,
`run.sandboxed` (each attempt's verdict),
`run.pr_opened` and `run.merged` to `audit_events`, and the webhook's
`run.queued` names the repository, so the feed shows every step of a heal.

| Command                          | Hosted API                                                          |
| -------------------------------- | ------------------------------------------------------------------- |
| `adamant status`                 | `GET /health`                                                       |
| `adamant runs`                   | `GET /runs`                                                         |
| `adamant run <id>`               | `GET /runs/:id` (status + `audit_events`)                           |
| `adamant watch`                  | `GET /activity` SSE                                                 |
| `adamant install <owner>/<repo>` | `GET /github/install`, then poll `GET /github/installations/status` |

`install` prints `https://github.com/apps/<GITHUB_APP_SLUG>/installations/new`
and waits until that exact owner and name is a `repositories` row. The CLI
does not hold the slug, a private key, or an installation token. Without
Postgres the API says install confirmation needs the hosted API; it does not
read the in-memory schema maps.

No GitHub token and no merge from the CLI. Its agent calls the model with
the user's own key, which never reaches the API, the worker or a command the
agent runs, and it can start a heal only through `POST /runs` like any session.
The repository picker reads the user's repositories with their local `gh`
login; that token stays inside `gh`. Until the API is hosted, the CLI defaults
to `http://localhost:8787`; switch the default to the hosted origin once it
exists.

## Identity

Two principals. Do not mix their tokens.

| Principal               | Authenticates how                   | Purpose                               |
| ----------------------- | ----------------------------------- | ------------------------------------- |
| User                    | Session from GitHub or Google OAuth | CLI + `POST /runs`                    |
| GitHub App installation | HMAC + per-call installation token  | What the agent may do on a bound repo |

Installation tokens are minted on demand and reused from the worker's memory
until shortly before they expire (`createGitHubClient` holds one per
installation). They are never stored in the CLI, Electron, sessions,
checkpoints, prompts, logs, or the sandbox.

The worker sees `{ runId }` only. It trusts a `runs` row the API already
created.

## Auth

| Route                               | Auth                  | Does                                                |
| ----------------------------------- | --------------------- | --------------------------------------------------- |
| GitHub webhook                      | `X-Hub-Signature-256` | Insert `webhook_deliveries`; maybe create a run     |
| `POST /runs`                        | Session, rate-limited | Start a run (10 at once, then 2 a minute, per user) |
| `GET /runs`                         | Session               | CLI list                                            |
| `GET /runs/:id`                     | Session               | CLI detail                                          |
| `GET /activity`                     | Session               | CLI watch (deliveries + audit, newest first)        |
| `GET /github/install`               | Session               | Public install URL from `GITHUB_APP_SLUG`           |
| `GET /github/installations/status`  | Session               | Exact `repositories` owner and name, or 404         |
| `GET /auth/{github,google}`         | None, rate-limited    | Browser sign-in: state + PKCE, redirect             |
| `POST /auth/github/cli/start`       | None, rate-limited    | Start a terminal sign-in (below)                    |
| `GET /auth/github/cli/begin`        | None, rate-limited    | The terminal's browser link to GitHub               |
| `GET/POST /auth/github/cli/confirm` | Confirmation cookie   | Show the code; confirm or cancel                    |
| `POST /auth/github/cli/token`       | Poll secret           | 202 until confirmed, then the token once            |

A session is a random token sent as `Authorization: Bearer` (or the
`adamant_session` cookie for a browser); Postgres keeps its SHA-256 only. A
session lookup that cannot reach Postgres answers 503 "The database is
unavailable", not 401 or 500, so a client retries instead of signing out.

### Sign-in

Every authorize redirect carries a fresh `state` (also an HttpOnly cookie
scoped to the callback) and a PKCE S256 challenge. The verifier is a new
column on that `oauth_states` row; the callback deletes the row (one use, 15
minutes) and sends the verifier only in the token exchange body, never in a
URL or a log. GitHub is asked for `user:email` only: `/user` gives the
numeric id and login, `/user/emails` the verified primary address. No
provider token is kept.

The terminal signs in through the browser, device-flow style:

1. `POST /auth/github/cli/start` returns a login id, a poll secret and a
   code (`XXXX-XXXX`, RFC 8628's no-vowel alphabet). The terminal prints
   "Confirm the code XXXX-XXXX in your browser" and opens `beginPath`.
2. `begin` makes the OAuth state and binds it to the login (opening the
   link again rebinds it). After GitHub, the callback names the user but
   mints no session: it sets an HttpOnly `adamant_cli_confirm` cookie and
   redirects to `/auth/github/cli/confirm`.
3. That page shows the code with "This is the code in my terminal" and
   "Cancel". It runs no script, cannot be framed (`frame-ancestors 'none'`,
   `X-Frame-Options: DENY`), escapes what it renders, and never holds the
   poll secret, the cookie or a token. Its POST must carry the cookie
   (SameSite=Lax) and a form token derived from it, and must not be
   cross-site (`Sec-Fetch-Site`).
4. The terminal polls `POST /auth/github/cli/token`. Only after the
   confirmation does one poll get a token, minted then; a cancel, a decline
   at GitHub or a failed callback answers 403, an unknown or expired login 404.

So a sign-in link sent to someone else shows them a code that matches no
terminal of theirs, and nothing reaches the sender's terminal unless they
confirm it anyway.

Logins live in `cli_logins` (`server/db/schema/cliLogins.ts`), so a restart
(`node --watch`) or another instance can answer any step: status
`pending` → `authorized` → `confirmed` → `consumed`, or `cancelled`, the user
id once GitHub has named one, and SHA-256 hashes of the login id, the poll secret,
the bound OAuth state and the confirmation cookie. "Issued once" is the
poll's `UPDATE … WHERE status = 'confirmed' RETURNING user_id`. Expired rows
go with expired OAuth states in the worker's hourly `cleanup_oauth_states`.
Tests use the in-memory store behind the same interface.

The unauthenticated routes that write a row (`/auth/{github,google}`,
`cli/start`, `cli/begin`) share a token bucket per client address (IPv6 by
/64): 20 at once, 20 a minute. It lives in each API process, so N instances
allow N times that, and it reads the TCP peer, not `X-Forwarded-For`;
behind a proxy every client shares the proxy's bucket, so limit at the
proxy too.

Webhook: known `installation_id`, bind the repo, insert
`webhook_deliveries` **before** the run. Duplicate `delivery_id` → ACK, no
second run. Failed `workflow_run` → `queued` run + enqueue `graph_step`.
Use the seed user as `actor_user_id` until OAuth exists.

Only a failure whose `head_branch` is the repo's default branch and whose
`head_repository` is the bound repo starts a heal. The heal PR is built on
`head_sha` and merged into the default branch, so a fork PR, a feature
branch, or an `adamant/*` PR would merge someone else's commits with the fix
(or heal itself in a loop). One heal per commit: each failing workflow sends
its own delivery, and the heal already reads every failed job at that SHA.

HITL (`POST /runs/:id/hitl`) is later. The heal merges without it.

When you add Electron login later: PKCE in main (its own, for a public
client), session secret in `safeStorage`, Postgres stores
`sessions.token_hash` only, renderer never sees the secret. Then `POST /runs` also checks collaborator access (401 /
403 / 404).

## Workers

`graphile-worker` is the queue (no `jobs` table). The API inserts `runs`
(`queued`) and enqueues a task. The worker claims it and runs the graph
in-process.

| Task           | Process        | Does                                                   |
| -------------- | -------------- | ------------------------------------------------------ |
| `graph_step`   | Graph worker   | `import` `server/agent` and `invoke` the LangGraph     |
| `sandbox_exec` | Sandbox worker | Start the container; write `sandbox_results`; no model |

`server/agent` has no `listen()` and must not import Hono.

```mermaid
flowchart LR
  User[App webhook or POST /runs] --> Api["server/api"]
  Api -->|insert run + enqueue graph_step| Pg[(PostgreSQL)]
  Api -->|202 runId| User
  Cli[adamant CLI] -->|GET| Api
  Pg -->|claim job| Worker["server/worker"]
  Worker -->|invoke thread_id = run_id| Agent["server/agent"]
  Agent --> OpenAI[OpenAI]
  Agent --> Tools[git / GitHub / Actions]
  Agent -->|enqueue sandbox_exec| Pg
  Worker -->|sandbox_exec| Box[Container]
  Agent -->|audit / status| Pg
```

```ts
import { compileDeepHealGraph } from '../agent/index.ts'

await compileDeepHealGraph({ runId, git, sandbox, recorder }, { checkpointer }).invoke(
  { runId, repository, baseSha },
  { configurable: { thread_id: runId } },
)
```

`thread_id = run_id`. `OPENAI_API_KEY` lives in the worker environment, never
on `runs`, in checkpoints, in the CLI, or in Electron.

The graph does not `interrupt()` for a human. After a passing sandbox the
graph opens the PR and merges it. HITL `interrupt()` is later.

Worker death: the job's lock expires and graphile-worker retries it. The
retry claims the same `running` row, starts the graph over on the same
thread with a fresh worktree and a fresh attempt budget (`initialState`), and
each attempt's `sandbox_results` and `patch_attempts` row is replaced, so the
push and merge gates read the retry's verdict and not the dead run's. A
thrown attempt that will be retried is a `run.attempt_failed` event on the
feed. Do not start a second job for the same run.

## Agent tools

LangGraph calls **tools**, not raw `child_process` from the model. Every
call is allowlisted, logged on `audit_events`, and attributed to `run_id`.
Unknown commands fail closed.

### git (graph worker)

Per-run worktree. Credentials through a one-shot `GIT_ASKPASS`, then discarded.

Allowed: `fetch`, `checkout`, `switch -c`, `status`, `diff`, `log`, `show`,
`rev-parse`, `add`, `commit`, `push` (agent branch only).

`git_read_file` reads a file from the run's worktree so the model sees the
code a failure points at. Read-only, confined to the worktree (no `..`, no
`.git`, no symlink out), bounded, and logged with its path but not its
contents. The commit holds only what `apply --index` staged, never files the
sandbox wrote.

Denied: push to the default branch, `push --force`, `reset --hard` of
protected refs, rebase onto default, credential helpers, untrusted
submodules.

The adapter sets the push refspec (`refs/heads/adamant/{run_id}`). The model
does not.

### Patch policy

`git_apply_patch` refuses a candidate (`denied`, with the reasons) when it
would make CI green without fixing the code (`server/agent/patch-policy.ts`).
The prompts ask the same, but a prompt is a request, and in auto mode a passing
sandbox is merged. Refused:

- any edit to CI configuration (`.github/workflows/`, `.github/actions/`,
  GitLab, CircleCI, Buildkite, Travis, Azure, Bitbucket, `Jenkinsfile`)
- deleting a test file, or moving it to where the runner no longer finds it
- adding a skip or focus marker in a test file or any `.rs` file (`it.skip`,
  `.only`, `.skipIf`, `.runIf`, `xit`, `this.skip()`, `{ skip: true }` as a
  test's options, `@pytest.mark.skip`, `t.Skip`, `#[ignore]`, `#[ignore = "…"]`,
  `@Disabled`, …). Editing a line that already had the marker is not adding one.
- removing more test cases than it adds, including `#[test]` functions in
  `src/*.rs`
- editing test runner configuration (`jest`/`vitest`/`playwright`/`cypress`/
  `karma` configs in JS, TS or JSON, `.mocharc`, `pytest.ini`), or a
  `conftest.py` collection hook (`collect_ignore`, `pytest_collection_modifyitems`)
- editing lint or format configuration (ESLint, Prettier, Biome, Ruff, flake8,
  pylint, mypy, golangci, clippy), or a `tsconfig`/`jsconfig` setting that
  decides what is checked (`strict*`, `noImplicit*`, `noUnused*`, `skipLibCheck`,
  `include`, `exclude`, …)
- adding a lint or type suppression (`eslint-disable`, `@ts-ignore`,
  `@ts-expect-error`, `@ts-nocheck`, `biome-ignore`, `prettier-ignore`, `# noqa`,
  `# type: ignore`, `# pylint: disable`, `#[allow(…)]`, `//nolint`,
  `@SuppressWarnings`)
- editing package registry configuration (`.npmrc`, `.yarnrc`, `pip.conf`, …),
  since install reaches package registries

Some files mix what a fix may change with what it may not, and the diff does not
say which part a line is in. For these the gateway reads the file before and
after applying the candidate, and puts the base back if a protected part changed:

- `package.json`: any `scripts` entry (CI runs `lint`, `typecheck` and the rest,
  and install runs the lifecycle scripts), and the `jest`, `ava`, `mocha`, `nyc`,
  `c8` and `vitest` keys. Dependency changes are allowed.
- `vite.config.*`: the `test: { … }` block vitest reads. Build options are allowed.
- `pyproject.toml` `[tool.pytest.ini_options]`, `setup.cfg` `[tool:pytest]`,
  `tox.ini` `[pytest]`. The rest of those files, dependencies included, is allowed.

Correcting a test's expected value, renaming a test and adding tests are
allowed. The refusal goes back to the model as the reason for the next
attempt, and the attempt counts like a diff that did not apply.

Not covered yet, so a diff can still hide a failure through:

- test options spread over several lines (`it('x', {` then `skip: true` below)
- an early `return` or a condition inside a test body, or a weakened assertion
- coverage thresholds outside `package.json`'s `jest`/`nyc`/`c8` keys
- lint or type settings in `pyproject.toml` (`[tool.ruff]`, `[tool.mypy]`),
  `setup.cfg` or `package.json`'s `eslintConfig`
- Go build tags or test-name changes that a runner's filter no longer matches
- a CI job that reads an environment variable or file the diff controls

### GitHub API

Contents, compare, commits, issues, pull requests, review comments, check
runs, and **`merge_pull_request`** for this run only.

`merge_pull_request` is allowed only when all of these hold:

- latest `sandbox_results.verdict` is `pass`, read back from the table, not
  from graph state
- the run's `pr_publications` row is set and matches the PR being merged
- the PR head is `refs/heads/adamant/{run_id}` on the bound repo
- the PR head commit is `pr_publications.head_sha`, the commit pushed after the
  sandbox passed, and the merge call passes it as `sha` so GitHub refuses if the
  head moves. A later push to the branch is never merged untested; a row with no
  `head_sha` is not merged at all
- squash merge (or the repo's one allowed method) — not a merge of some
  other branch

Denied: merging any other PR, delete default branch, admin/ruleset edits,
token minting, anything outside the bound `repo_id`. The model does not
pick the PR number; the adapter reads it from the run.

### GitHub Actions

Read and wait. Do not treat Actions as the sandbox.

| Tool                             | Use                                         |
| -------------------------------- | ------------------------------------------- |
| `list_workflow_runs`             | CI on the agent branch / PR                 |
| `get_workflow_run` / jobs / logs | Diagnose a red build                        |
| `rerun_failed_jobs`              | After a patch (later; the heal can skip it) |
| `workflow_dispatch`              | Only workflows tagged `adamant-allowed`     |

### git in the sandbox

Detached worktree, remotes and credentials stripped. May `diff` / `log`.
Cannot `push`, `fetch`, or see `GIT_ASKPASS`.

### Heal agent (Deep Agents)

The worker always uses `compileDeepHealGraph` in `server/agent/deep.ts`.
LangGraph owns retrieve → repair → sandbox → open PR → merge. Deep Agents
owns one investigation-and-repair conversation inside the repair step:
inspect the repository, plan, try a diff, read test feedback, and revise it.
It returns a validated diagnosis, plan, and full unified diff. Outer validation
failures are fed into the next repair attempt; the default remains two attempts.

| Tool                                                         | Scope                                              | Enforcement / logging                                                         |
| ------------------------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `list_files`, `read_repo_file`, `search`                     | Run's checkout, read-only                          | `SecureGitClient`; paths and queries logged, contents excluded                |
| `try_patch`                                                  | Apply a full diff, validate, then restore the base | Gateway + sandbox; `sandbox_try_patch` and `run.agent_tried`                  |
| `ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep` | Private in-memory scratch files                    | `StateBackend`; no host filesystem or shell                                   |
| `write_todos`                                                | Bounded repair plan                                | `run.plan_updated` audit                                                      |
| `task`                                                       | At most two read-only investigations               | Same model and shared model-call budget; no patch trials or nested delegation |

`ALLOWED_DEEP_TOOLS` is enforced both when exposing tools and when executing
calls. Tool arguments have schemas and size limits. Every executable tool call
records its name, argument size, outcome, and duration under the run's recorder;
repository operations also retain their gateway records. Results are redacted
and bounded. Unknown tools, shell execution, and model-directed publishing
fail closed. Parallel reads can overlap; patch trials own the checkout until
reset completes, so neither another trial nor a read can race them.

Each repair allows three sandbox trials, 40 model calls across the parent,
delegates and summarization, and 160 graph steps. Exhausting the model or
graph budget spends an outer attempt. Provider errors propagate to the worker.
The agent has no persistent cross-run memory or inner checkpointer. Only the
outer graph checkpoints with `thread_id = run_id`; model credentials stay in
worker memory. LangSmith tracing is forced off for the whole worker process, even
when the environment turns it on, because graph state holds customer code.

A trial is evidence for the model only. The graph reapplies the final diff,
independently validates it, persists `sandbox_results`, and only then can the
existing push / PR / merge gates succeed. The structured `repair_result` is
validated output, not permission to publish. Manual mode still leaves the PR
open for review. `ADAMANT_HEAL_AGENT` is no longer used.

### Finding work without webhooks

GitHub does not redeliver a delivery that failed or went to the wrong URL.
The worker's `sync_github` task (every minute, at boot, and when the CLI is
waiting on an install) reads the App's installations and repositories,
binds them, and queues a heal when a default branch's newest commit has a
failed workflow, with the webhook's idempotency key
(`workflow_run:{sha}`), so the two paths never heal one commit twice. It
also settles runs left for review (below). `server/worker/doctor.ts` reads
the App's webhook settings at boot and from `scripts/adamant` and says when
the App sends to a channel this machine does not forward, or has no secret.

### Merge mode

The terminal's approval mode is saved on the user (`users.auto_merge`,
`PUT /settings`). Just before the merge the worker reads the mode of the
run's creator, else of the user signed in with the GitHub account that
owns the repository (`github_installations.account_github_id`), else of
the user who installed the App (`github_installations.installed_by_github_id`,
which is how an organization's repository gets a mode, since an organization
never signs in), else merges. Manual leaves the PR open: the run ends `awaiting_hitl` with a
`run.awaiting_review` event, and the sync marks it `succeeded` when someone
merges the PR or `aborted` when it is closed.

### Sandbox profile

The sandbox commands come from the checkout. A Node project gets its package
manager from `packageManager` or its lockfile (npm, pnpm, or Yarn classic or
modern), and its Node version from the workflow's `node-version`, then `.nvmrc`
or `.node-version`, then `engines`. pnpm and Yarn are installed into the worktree
(`.adamant-tools`, excluded from the run's git), because the test containers have
no network and the newest Node images ship neither Yarn nor Corepack. A project
with nothing to install at the root runs in the folder its workflow's
`working-directory` names. Every Node container gets `CI=true`, as CI does.
`ADAMANT_SANDBOX_*` values changed from their defaults are left alone.

A repository with Python packaging runs in `python:<CI version>-slim` with a venv
in the worktree (`.adamant-venv`, excluded from the run's git) and `pytest`.
`ADAMANT_SANDBOX_PROFILE=fixed` turns detection off.

### Re-running the step that failed

Tests alone say nothing about a failure in lint, a type check or a build, so a
patch has to pass the CI step that failed as well. The worker asks GitHub which
steps failed at the failing commit, finds each in its workflow file and runs its
script with no network, from the step's own folder, after any focused tests and
before the full suite. `pass` needs all of them.

A step the sandbox cannot run truthfully (a `uses:` action, CI secrets, a `${{ }}`
expression, a shell other than bash or sh, or a step it cannot find) makes the
result `error`, never `pass`. A step that only installs dependencies is covered by
the sandbox's own install.

### Limits on one run

Runs of one repository go through their own job queue, `heal:{repository_id}`, so
two red builds cannot heal at once and open duplicate PRs. A run stops with
`run.budget_exceeded`, without another attempt, once it has used
`ADAMANT_RUN_MAX_TOKENS` tokens at full price (default 1,500,000; cached input does
not count) or `ADAMANT_RUN_MAX_MINUTES` of repair time (default 45).

### When the default branch moves

A fix is proven only against the commit it was tested on. The gateway's read-only
`git_base_status` compares the default branch with the run's base before the first
sandbox, before opening the PR and before merging. A move before the PR stops the
run (`run.superseded` if the new commit's CI is green, otherwise `run.base_moved`);
a still-red branch gets its own run from the new commit's failure. A move after the
PR leaves it open for a person (`run.awaiting_review`).

### Reproducing first

Before any model call, `reproduceNode` installs and runs the failed steps against
the unpatched checkout, or the tests when no step is known. The repair starts only
if one of them fails there. The run stops as `failed`, having changed nothing, when
they all pass (flaky, or specific to the CI machine), a step cannot be run, the
project will not install, a command is missing from the image (exit 126 or 127), or
the sandbox times out. A failed install counts as reproducing only when an install
step is what failed in CI. This writes no `sandbox_results` row, so it can never
satisfy the merge gate.

## Who can see what

If you can open a repository on GitHub, you can see its runs and activity. At
GitHub sign-in the API asks GitHub which installations and repositories the person
can access (`GET /user/installations`), and saves only that list
(`user_repository_access`), never the token. A list counts for 7 days, until the
next sign-in replaces it. The account the App is installed on also counts, and so
does whoever installed it for the first 7 days, so a fresh install shows up at once.

This filters `/runs`, `/runs/:id`, `/github/repositories`,
`/github/installations/status` and every event on `/activity`, history and live.
Starting a heal needs the same access. Anything not confirmed shows nothing: a
Google-only user sees only runs they started, and an event tied to no run,
repository or installation goes to nobody.

Only a GitHub App's own user token can list installations, so
`GITHUB_OAUTH_CLIENT_ID` must be the App's client ID. With any other, GitHub
refuses, the API logs why, and users see only their own runs.

## Keeping data

`installation` events `deleted`, `suspend` and `unsuspend`, and
`installation_repositories` `removed`, hide those repositories and refuse new runs
on them. Rows stay, because runs reference them. The minute sync catches any such
event that never arrived, but removes nothing on a read that came back empty or
incomplete.

`cleanup_retention` runs nightly and deletes webhook deliveries, audit events, tool
calls, patch attempts, triage results and the graph checkpoints of finished runs
once older than `ADAMANT_RETENTION_DAYS` (default 90). `sandbox_results` and
`pr_publications` stay as the record of what was merged and why.

## Run state

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> succeeded: sandbox passed and this run's PR merged
  running --> awaiting_hitl: manual mode, PR open for review
  awaiting_hitl --> succeeded: someone merged the PR
  awaiting_hitl --> aborted: the PR was closed
  running --> failed
```

`runs.status` is coarse: `queued`, `running`, then `succeeded` or `failed`.
The graph checkpoint holds which node is executing. A merged `pull_request`
webhook may confirm `succeeded` for our PR; it must not merge a second time.

`awaiting_hitl` stays in the check constraint for later. A merge without a
passing `sandbox_results` row is rejected. Push and open-PR are rejected the
same way.

## Graph

Commit locally. Sandbox. Push the agent branch **once**, after a pass, open
the PR, merge it.

```mermaid
flowchart TD
  retrieve[Clone and inspect] --> diagnose[Diagnose including Actions logs]
  diagnose --> plan[Plan]
  plan --> patch[Commit locally]
  patch --> sandbox[Sandbox]
  sandbox --> diagnose: fail retries left
  sandbox --> openPr[Push adamant/run_id and open PR]
  openPr --> mergePr[Merge that PR]
```

`diagnose_attempts` is capped on the run.

## Data

Enums, columns, migrations: [database.md](database.md). There is no `jobs`
table.

```mermaid
erDiagram
  users ||--o{ sessions : has
  installations ||--o{ repo_bindings : covers
  repo_bindings ||--o{ runs : scopes
  users ||--o{ runs : acts
  webhook_deliveries ||--o| runs : mayCreate
  runs ||--o{ sandbox_results : produces
  runs ||--o{ hitl_decisions : requires
  runs ||--o{ tool_invocations : records
  runs ||--o{ audit_events : emits

  users {
    uuid id PK
    bigint github_id UK
  }
  sessions {
    uuid id PK
    uuid user_id FK
    text token_hash
    timestamptz expires_at
  }
  installations {
    uuid id PK
    bigint github_installation_id UK
  }
  repo_bindings {
    uuid id PK
    uuid installation_id FK
    bigint github_repo_id UK
    text full_name
  }
  webhook_deliveries {
    text delivery_id PK
    uuid run_id FK
  }
  runs {
    uuid id PK
    uuid actor_user_id FK
    uuid repo_binding_id FK
    text status
    int version
    int diagnose_attempts
    text base_sha
    text agent_branch
    int pr_number
    text idempotency_key UK
  }
  sandbox_results {
    uuid id PK
    uuid run_id FK
    text verdict
    text artifact_key
  }
  hitl_decisions {
    uuid id PK
    uuid run_id FK
    uuid actor_user_id FK
    text decision
  }
  tool_invocations {
    uuid id PK
    uuid run_id FK
    text tool
    text name
    jsonb args_redacted
    text result_status
  }
  audit_events {
    bigint id PK
    uuid run_id FK
    text action
    jsonb detail
    timestamptz at
  }
```

- Queue: graphile-worker (`graph_step` / `sandbox_exec`, payload `{ runId }`)
- Checkpoints: LangGraph library tables, `thread_id = run_id`
- `runs.idempotency_key`: `workflow_run:{head_sha}` or client `Idempotency-Key`
- Redact tool args before persist (no tokens)

## Heal path

```mermaid
sequenceDiagram
  participant Gh as GitHub
  participant Api as API
  participant Pg as Postgres
  participant Graph as Graph worker
  participant Box as Sandbox

  Gh ->> Api: workflow_run failed HMAC
  Api ->> Pg: delivery + queued run + job
  Api -->> Gh: 202
  Graph ->> Pg: claim
  Graph ->> Gh: checkout SHA, fetch logs
  Graph ->> Graph: commit locally
  Graph ->> Box: sandbox_exec
  Box -->> Pg: verdict
  Graph ->> Gh: push adamant/run_id, open PR, merge it
  Gh ->> Api: pull_request merged HMAC
  Api ->> Pg: run merged + activity
```

`POST /runs` is the same after the 202. `adamant watch` reads `/activity`.

## Sandbox

Host clones, strips remotes and credentials, then starts the container.

- network off during tests. Install runs on an internal Docker network with no
  route out; its only way off is `adamant-egress-proxy`, which tunnels HTTPS to
  package registries and refuses everything else, the cloud metadata address
  included. `ADAMANT_SANDBOX_REGISTRY_HOSTS` adds hosts (a private registry, or
  `github.com` for git dependencies); until then those installs fail
- the unpatched install runs lifecycle scripts, since that is the project's own
  code. A candidate's install does not, so a patch cannot add a postinstall or
  edit a file one runs. It can still change the manifests, because a dependency
  bump is a legitimate fix. Python builds have no equivalent switch, so a
  candidate's `setup.py` still runs, limited by the proxy
- on a cloud host, also block the instance metadata address at the host, as a
  second layer behind the proxy:
  `iptables -I DOCKER-USER -d 169.254.169.254 -j DROP` (AWS, GCP and Azure all
  serve credentials there; make the rule persistent)
- no `docker.sock`, dropped caps, memory / CPU / PID / time limits
- one container per job, destroyed on exit
- a package cache per repository, mounted at `/adamant-cache` during install
  only; never another repository's
- logs go to the artifact store; `verdict` is `pass` or `fail`

## Failure

| Case                       | What happens                                   |
| -------------------------- | ---------------------------------------------- |
| Duplicate webhook          | `delivery_id` PK, ACK, no second run           |
| Worker death               | lock TTL; the retry restarts the graph         |
| git / API 403              | fail the run; do not retry from the sandbox    |
| Actions timeout            | treat as fail evidence; sandbox still required |
| Merge without sandbox pass | denied; run stays unmerged                     |
| Merge of a different PR    | denied; fail the run                           |
| Merged PR we did not open  | Store delivery; CLI shows it; no heal          |
| Bad webhook HMAC           | 401; no `webhook_deliveries` row               |
| No / expired session       | 401 on `POST /runs`                            |
| Session ok, no repo access | 403 (when OAuth exists)                        |

## Later

HITL before merge, Electron Heal, OAuth, agent-on-checkout, fingerprints,
`/adamant approve`.

## Ruleset

[`adamant-protocols.json`](../adamant-protocols.json) is the desired live ruleset. It targets
`~DEFAULT_BRANCH` and requires CodeRabbit's native status so a pull request cannot merge while its
review is still processing. Repository administrators keep the GitHub ruleset aligned with this
file.
