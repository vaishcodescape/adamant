# Database

> Desktop direction: [Local repository orchestration](local-orchestrator.md) is the
> current architecture and implementation plan. The material below documents the
> retained hosted CI-healing compatibility system and its historical roadmap.
> Docker deployment files have been removed; the desktop uses a local SQLite host.

Schema for the hosted backend. Tasks in [tasks.md](tasks.md). Why the
tables exist: [backend-architecture.md](backend-architecture.md).

**Done when:** empty DB migrates; you can insert a `queued` run. Do not invent
tables that are not below. Do not wait for Electron OAuth.

---

## What we use

| Piece             | Choice                                     | Notes                                                 |
| ----------------- | ------------------------------------------ | ----------------------------------------------------- |
| Database          | PostgreSQL 16                              | One local instance via Compose                        |
| ORM               | Drizzle                                    | Schema in TypeScript; SQL migrations checked in       |
| Driver            | `pg`                                       | Same pool for API, worker, and LangGraph checkpointer |
| Job queue         | `graphile-worker`                          | **Replaces** the `jobs` table in the architecture ERD |
| Graph checkpoints | `@langchain/langgraph-checkpoint-postgres` | Library tables; `thread_id = run_id`                  |

Run state lives in `runs`. Queue state lives in graphile-worker's own schema. Do not create
`jobs`.

---

## What not to build

- A hand-rolled `jobs` table (`kind`, `locked_by`, `available_at`, …). graphile-worker already
  does `SKIP LOCKED` + `LISTEN/NOTIFY`.
- Columns for GitHub installation tokens, OAuth access tokens, or raw `Authorization`
  secrets. Installation tokens live only in worker memory; store only `sessions.token_hash`,
  never the bearer or a GitHub user token.
- Failure fingerprints, monthly budgets, `.adamant.yml`, or review-memory
  tables. Those are later.
- Soft-delete. We do not delete runs.
- A second database for the agent. API, worker, and checkpointer share one `DATABASE_URL`.

---

## Package layout

Schema, API, worker, agent, and sandbox share one package, `@adamant/server`
(`server/package.json`). `server/db` is a directory in that package. It must
not import `hono` or `server/agent`. `server/api` must not import
`server/agent` either.

```
server/                      @adamant/server
  package.json
  tsconfig.json
  api/                       Hono
  worker/                    graphile-worker
  agent/                     LangGraph
  sandbox/                   docker CLI runner
  db/
    drizzle.config.ts
    client.ts                createDb(DATABASE_URL) — one Pool
    schema/
      index.ts               re-export every table
      users.ts               users, sessions
      github.ts              installations, repositories
      webhooks.ts
      runs.ts
      sandbox.ts
      triage.ts
      hitl.ts
      publication.ts
      audit.ts
    drizzle/                 generated SQL — commit this
```

`server` is the backend package in `pnpm-workspace.yaml`.

Scripts on `@adamant/server`:

| Script        | Command                                                         |
| ------------- | --------------------------------------------------------------- |
| `db:generate` | `drizzle-kit generate --config db/drizzle.config.ts`            |
| `db:migrate`  | `drizzle-kit migrate --config db/drizzle.config.ts`             |
| `db:studio`   | `drizzle-kit studio --config db/drizzle.config.ts` (local only) |

`server/db/drizzle.config.ts` points at `db/schema/index.ts` and `db/drizzle`,
resolved from `server/`. It reads `process.env.DATABASE_URL` and fails if the
URL is missing. Run the scripts from the repo root with
`pnpm --filter @adamant/server db:migrate`.

---

## Local Postgres

R1 lands this first so R2 can migrate. Historical database provisioning example (not a shipped deployment file):

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: adamant
      POSTGRES_PASSWORD: adamant
      POSTGRES_DB: adamant
    ports:
      - '5432:5432'
    volumes:
      - adamant-pg:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U adamant -d adamant']
      interval: 2s
      timeout: 5s
      retries: 10

volumes:
  adamant-pg:
```

Env (`.env` is gitignored; commit `.env.example` at the repo root):

```
DATABASE_URL=postgres://adamant:adamant@localhost:5432/adamant
```

Do not give the API its own env file for secrets the worker also needs. One root
`DATABASE_URL` is enough for local work.

```bash
pg_isready -d "$DATABASE_URL"
pnpm --filter @adamant/server db:migrate
```

Done when `psql "$DATABASE_URL" -c '\dt'` lists the Adamant tables below.

---

## Enums

Use Drizzle `pgEnum` so the database rejects illegal values. R10 copies these strings into
`@adamant/contract` zod enums — do not invent a second set.

### `run_status`

From the [run state machine](backend-architecture.md#run-state):

| Value               | Who writes it                  | Meaning                                             |
| ------------------- | ------------------------------ | --------------------------------------------------- |
| `queued`            | API on webhook or `POST /runs` | Job not yet claimed                                 |
| `running`           | Worker                         | Heal graph is in progress                           |
| `report_only`       | unused                         | Reserved                                            |
| `awaiting_hitl`     | unused                         | Later: wait for a human before merge                |
| `changes_requested` | unused                         | Later: a human asked for another attempt            |
| `publishing`        | unused on this column          | The graph uses this in checkpoint state, not here   |
| `succeeded`         | Worker, or the merge webhook   | This run's PR was merged                            |
| `aborted`           | unused                         | Later: stopped before merge                         |
| `failed`            | Worker                         | Terminal error (attempts exhausted, tool denied, …) |

The column is `text` plus a CHECK constraint, not a Postgres enum. Legal
writes today:

```
queued → running → succeeded | failed
```

The heal does not enter `awaiting_hitl`. The value stays in the check so a
later human approval does not need a migration.

### `hitl_decision`

`approve` | `request_changes` | `abort`

### `sandbox_verdict`

`pass` | `fail`

Timeouts are `fail`. There is no `error` verdict — treat infra failure as `fail` and fail the run.

### `tool_result_status`

`ok` | `error` | `denied`

`denied` is the fail-closed path (unknown tool, out-of-repo, force-push).

---

## Tables

Types match the architecture ERD. Extra columns are marked **(exec)** — they are for migrate /
debug / the agreed timing work, not a new product idea.

UUID primary keys: `uuid().primaryKey().defaultRandom()`.
Timestamps: `timestamptz`.
Never store secrets in `jsonb`.

### `users`

| Column           | Type        | Constraints                             |
| ---------------- | ----------- | --------------------------------------- |
| `id`             | uuid        | PK                                      |
| `github_user_id` | text        | unique, nullable during OAuth migration |
| `username`       | text        | not null                                |
| `email`          | text        | nullable, unique case-insensitively     |
| `display_name`   | text        | nullable; the provider profile's name   |
| `auto_merge`     | boolean     | not null, default true                  |
| `created_at`     | timestamptz | not null, default now() **(exec)**      |
| `updated_at`     | timestamptz | not null, default now() **(exec)**      |

`display_name` is the name on the GitHub or Google profile. The account shows it, and
shows the login when it is null. A GitHub account does not show `email`.

`auto_merge` is the terminal's approval mode (`PUT /settings`). Before a heal merges its PR the
worker reads it for the run's creator, else for the user whose GitHub identity owns the
repository's installation (`github_installations.account_github_id`), else for the user who
installed the App (`github_installations.installed_by_github_id`); with none of them it merges.

### `user_identities`

Links one Adamant user to a GitHub or Google account without storing provider access or refresh
tokens. The pair `(provider, provider_user_id)` is unique, so concurrent callbacks cannot attach
one provider account twice. A provider email links a sign-in to an existing user only when that
provider reports it verified **and** a different provider's identity on that user also holds it;
`users.email` alone is a sign-up snapshot and never vouches. Email comparison is normalized to
lowercase and backed by the case-insensitive `users_email_uidx` index.

| Column             | Type        | Constraints                                 |
| ------------------ | ----------- | ------------------------------------------- |
| `id`               | uuid        | PK                                          |
| `user_id`          | uuid        | not null, FK → `users.id` on delete cascade |
| `provider`         | text        | not null, check GitHub or Google            |
| `provider_user_id` | text        | not null                                    |
| `email`            | text        | nullable, verified provider email           |
| `created_at`       | timestamptz | not null, default now()                     |
| `updated_at`       | timestamptz | not null, default now()                     |

### `oauth_states`

Single-use CSRF state for an OAuth authorization request. Each random state is unique and expires
after 15 minutes. Callback consumption is one atomic `DELETE ... RETURNING` guarded by provider and
expiry, so a state cannot be replayed by concurrent callbacks. The worker deletes expired rows
hourly through the indexed `cleanup_oauth_states` task in batches of 1,000, stopping after a
partial batch or 50 batches.

| Column          | Type        | Constraints                      |
| --------------- | ----------- | -------------------------------- |
| `id`            | uuid        | PK                               |
| `state`         | text        | unique, not null                 |
| `provider`      | text        | not null, check GitHub or Google |
| `code_verifier` | text        | nullable; the PKCE verifier      |
| `created_at`    | timestamptz | not null, default now()          |
| `expires_at`    | timestamptz | not null                         |

Index: `oauth_states_expires_at_idx` on `expires_at`. The PKCE (S256) verifier never leaves the
server: the authorize URL carries only its challenge. A state row without one predates PKCE and is
refused.

### `cli_logins`

A terminal's browser sign-in, from `POST /auth/github/cli/start` until its poll is answered. Only
hashes of the login id, poll secret, bound OAuth state and confirmation cookie are stored; the
`XXXX-XXXX` user code is plain text because on its own it grants nothing. The browser must confirm
that code on a server-rendered page before the poll can return a session, which stops a link sent
to someone else from signing the sender in. The session is minted once, by a conditional
`UPDATE … WHERE status = 'confirmed' RETURNING`, and is never stored here. Expired rows go with
`cleanup_oauth_states`.

| Column             | Type        | Constraints                                       |
| ------------------ | ----------- | ------------------------------------------------- |
| `id`               | uuid        | PK                                                |
| `login_id_hash`    | text        | unique, not null                                  |
| `poll_secret_hash` | text        | not null                                          |
| `user_code`        | text        | not null                                          |
| `state_hash`       | text        | unique, nullable until the browser begins         |
| `confirm_hash`     | text        | unique, nullable until GitHub names the user      |
| `status`           | text        | not null, default `pending`, checked              |
| `user_id`          | uuid        | FK → `users.id` on delete cascade; set once named |
| `created_at`       | timestamptz | not null, default now()                           |
| `expires_at`       | timestamptz | not null                                          |

Index: `cli_logins_expires_at_idx` on `expires_at`.

### `sessions`

The client holds an unguessable secret (Electron: `Authorization: Bearer`;
browser: `HttpOnly` cookie). Postgres stores only `token_hash`. `id` is a
lookup key, not the bearer. See [backend-architecture.md](backend-architecture.md#user-authentication).

| Column         | Type        | Constraints                                  |
| -------------- | ----------- | -------------------------------------------- |
| `id`           | uuid        | PK                                           |
| `user_id`      | uuid        | not null, FK → `users.id` on delete cascade  |
| `token_hash`   | text        | unique, not null (hash of the bearer secret) |
| `expires_at`   | timestamptz | not null                                     |
| `created_at`   | timestamptz | not null, default now() **(exec)**           |
| `revoked_at`   | timestamptz | nullable                                     |
| `last_used_at` | timestamptz | nullable                                     |

Indexes: `sessions_user_id_idx` on `user_id`; unique on `token_hash`.
Never log the raw secret. Never store GitHub user access tokens here.

### `installations`

GitHub App installation. Tokens live only in worker memory and **must not** appear here.

| Column                   | Type        | Constraints                         |
| ------------------------ | ----------- | ----------------------------------- |
| `id`                     | uuid        | PK                                  |
| `github_installation_id` | bigint      | unique, not null                    |
| `account_github_id`      | bigint      | nullable; the owner's GitHub id     |
| `installed_by_github_id` | bigint      | nullable; the installer's GitHub id |
| `created_at`             | timestamptz | not null, default now() **(exec)**  |

### `repo_bindings`

Bind the eval repo to the GitHub App installation. Webhook and
`POST /runs` both need this row. Collaborator checks wait for OAuth.

| Column            | Type        | Constraints                                |
| ----------------- | ----------- | ------------------------------------------ |
| `id`              | uuid        | PK                                         |
| `installation_id` | uuid        | not null, FK → `installations.id` restrict |
| `github_repo_id`  | bigint      | unique, not null                           |
| `full_name`       | text        | not null (`owner/repo`)                    |
| `created_at`      | timestamptz | not null, default now() **(exec)**         |

Index: `repo_bindings_installation_id_idx` on `installation_id`.

### `runs`

| Column              | Type         | Constraints                                                     |
| ------------------- | ------------ | --------------------------------------------------------------- |
| `id`                | uuid         | PK                                                              |
| `actor_user_id`     | uuid         | not null, FK → `users.id` restrict (seed user until OAuth)      |
| `repo_binding_id`   | uuid         | not null, FK → `repo_bindings.id` restrict                      |
| `status`            | `run_status` | not null, default `queued`                                      |
| `version`           | integer      | not null, default `0`                                           |
| `diagnose_attempts` | integer      | not null, default `0`                                           |
| `base_sha`          | text         | not null (failing commit)                                       |
| `agent_branch`      | text         | not null, `adamant/{run_id}` — adapter sets this, not the model |
| `pr_number`         | integer      | nullable until a PR exists                                      |
| `idempotency_key`   | text         | unique, not null                                                |
| `created_at`        | timestamptz  | not null, default now() **(exec)**                              |
| `updated_at`        | timestamptz  | not null, default now() **(exec)**                              |

`idempotency_key` is `workflow_run:{head_sha}` or the client `Idempotency-Key`.

`version` is for later HITL (`UPDATE … WHERE version = $2` → 409). The heal
does not need it to merge.

Merge without a passing `sandbox_results` row is rejected in the worker, not
by a DB trigger.

Indexes:

- unique `runs_idempotency_key_uidx` on `idempotency_key`
- `runs_repo_binding_id_idx` on `repo_binding_id`
- `runs_status_idx` on `status`

Cap `diagnose_attempts` in the worker (product default: small integer, e.g. 3). The column is a
counter, not the cap.

### `webhook_deliveries`

Duplicate GitHub deliveries ACK and do not start a second run. The CLI
`watch` feed reads this table (`GET /activity`).

| Column        | Type        | Constraints                                                                  |
| ------------- | ----------- | ---------------------------------------------------------------------------- |
| `delivery_id` | text        | PK (GitHub `X-GitHub-Delivery`)                                              |
| `run_id`      | uuid        | nullable, FK → `runs.id` on delete set null                                  |
| `event`       | text        | not null **(exec)** — `workflow_run`, `pull_request`, `ping`, `installation` |
| `action`      | text        | nullable **(exec)** — `completed`, `closed`, …                               |
| `pr_number`   | integer     | nullable **(exec)** — set on pull_request                                    |
| `summary`     | text        | not null **(exec)** — short, no tokens                                       |
| `received_at` | timestamptz | not null, default now() **(exec)**                                           |

`run_id` is null when we ACK a delivery we do not turn into a run (ping,
someone else's merge, ignored event). Insert the delivery row **before**
creating the run; on unique-violation, return the existing row and stop.

Merged PRs that are not ours still get a row (`event = pull_request`,
`action = closed`, `pr_number` set). That is how the CLI lists every merge
without a new table.

Index: `webhook_deliveries_received_at_idx` on `received_at` (for
`GET /activity`).

### `sandbox_results`

| Column         | Type              | Constraints                                 |
| -------------- | ----------------- | ------------------------------------------- |
| `id`           | uuid              | PK                                          |
| `run_id`       | uuid              | not null, FK → `runs.id` restrict           |
| `verdict`      | `sandbox_verdict` | not null                                    |
| `artifact_key` | text              | not null (log object key; not the log body) |
| `created_at`   | timestamptz       | not null, default now() **(exec)**          |

A run may have many rows (one per attempt). Open and merge only when the
**latest** row is `pass`. Index: `sandbox_results_run_id_idx` on `run_id`.

Do not put sandbox stdout in this table. Artifacts are files (or object storage later).

### `pr_publications`

One row per run, written when the worker opens the run's PR.

| Column             | Type        | Constraints                                          |
| ------------------ | ----------- | ---------------------------------------------------- |
| `id`               | uuid        | PK                                                   |
| `run_id`           | uuid        | not null, unique, FK → `runs.id` on delete cascade   |
| `repository_id`    | uuid        | not null, FK → `repositories.id` restrict            |
| `github_pr_number` | integer     | not null, unique with `repository_id`                |
| `pr_url`           | text        | not null                                             |
| `base_sha`         | text        | not null                                             |
| `candidate_hash`   | text        | not null                                             |
| `head_sha`         | text        | nullable; the commit pushed after the sandbox passed |
| `body`             | text        | nullable; the PR body as opened                      |
| `created_at`       | timestamptz | not null, default now()                              |

`head_sha` and `body` are null on rows written before they were recorded. A run whose
`head_sha` is null is not merged by Adamant. `GET /runs/:id` redacts `body` again and cuts it at
20 000 characters.

### `hitl_decisions`

| Column          | Type            | Constraints                        |
| --------------- | --------------- | ---------------------------------- |
| `id`            | uuid            | PK                                 |
| `run_id`        | uuid            | not null, FK → `runs.id` restrict  |
| `actor_user_id` | uuid            | not null, FK → `users.id` restrict |
| `decision`      | `hitl_decision` | not null                           |
| `created_at`    | timestamptz     | not null, default now() **(exec)** |

Index: `hitl_decisions_run_id_idx` on `run_id`. Keep history; the latest row is the current
decision.

### `tool_invocations`

Written by the tool gateway. Args are redacted **before** insert (no tokens, no `Authorization`,
no `GIT_ASKPASS` output).

| Column          | Type                 | Constraints                                             |
| --------------- | -------------------- | ------------------------------------------------------- |
| `id`            | uuid                 | PK                                                      |
| `run_id`        | uuid                 | not null, FK → `runs.id` restrict                       |
| `tool`          | text                 | not null (`git` / `github` / `actions` / `sandbox`)     |
| `name`          | text                 | not null (allowlisted name, e.g. `get_failed_job_logs`) |
| `args_redacted` | jsonb                | not null                                                |
| `result_status` | `tool_result_status` | not null                                                |
| `created_at`    | timestamptz          | not null, default now() **(exec)**                      |

Index: `tool_invocations_run_id_idx` on `run_id`.

### `audit_events`

Append-only. `started_at` / `ended_at` are optional (later timings).

| Column       | Type        | Constraints                                                        |
| ------------ | ----------- | ------------------------------------------------------------------ |
| `id`         | bigint      | PK, identity / `bigserial`                                         |
| `run_id`     | uuid        | not null, FK → `runs.id` restrict                                  |
| `action`     | text        | not null (`graph.retrieve`, `sandbox.exec`, `hitl.approve`, …)     |
| `detail`     | jsonb       | not null, default `{}` — redacted; include `attempt` when relevant |
| `at`         | timestamptz | not null, default now() — event time from the ERD                  |
| `started_at` | timestamptz | nullable **(exec, agreed timing)**                                 |
| `ended_at`   | timestamptz | nullable **(exec, agreed timing)**                                 |

Index: `audit_events_run_id_at_idx` on `(run_id, at)`.

Do not put tokens in `detail`. `GET /runs/:id` and `GET /activity` read this.

A `heal.skipped` event has a null run: the daily limit stopped an automatic heal before a run
existed. Its payload holds `reason: 'daily-limit'`, `repositoryId`, `sourceSha`,
`idempotencyKey`, `limit` and `nextHealAt`. It is written once per repository and idempotency
key, so a failure the sync sees every minute does not add a row each time.

### `repository_heal_settings`

One row per repository; a repository without a row reads as the defaults.

| Column              | Type        | Constraints                                 |
| ------------------- | ----------- | ------------------------------------------- |
| `repository_id`     | uuid        | PK, FK → `repositories.id` cascade          |
| `automatic`         | boolean     | not null, default `true`                    |
| `model_settings`    | jsonb       | not null, default `{}`                      |
| `max_heals_per_day` | integer     | not null, default 3, check between 1 and 20 |
| `updated_at`        | timestamptz | not null, default now()                     |

New repositories start with healing on, so a failed default-branch check starts a heal. Migration
`0014` made the default off and gave every repository that existed before it a row with
`automatic = true`; migration `0016` makes the default on again and leaves saved rows as they are.
`max_heals_per_day` counts every run of the repository started in the last rolling 24 hours,
conflict repairs included.

---

## Tables we do not own

### graphile-worker

Install with the library's own migrate (see its docs). Default schema is `graphile_worker`.
Leave it alone in Drizzle.

Enqueue from `createRun`:

- task name: `graph_step` or `sandbox_exec` (the old `jobs.kind` values)
- payload: `{ runId }` only — no tokens
- `jobKey` / uniqueness: prefer `runId` + kind so a retry does not double-enqueue

Worker death: graphile-worker lock TTL. Resume the LangGraph checkpoint for that `run_id`.

### LangGraph checkpoints

`PostgresSaver.fromConnString(DATABASE_URL)` then `await saver.setup()` once on worker boot.
Library tables (`checkpoints`, …). `thread_id = run_id`. Do not model these in Drizzle. Do not
write tokens into checkpoint state.

---

## Client rules

```ts
// server/db/client.ts — sketch
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema/index.ts'

export function createDb(url: string) {
  const pool = new Pool({ connectionString: url })
  return drizzle(pool, { schema })
}
```

- One `Pool` per process (API process, worker process).
- Read `DATABASE_URL` in the process entrypoint; pass it in. Do not import `process.env` from
  random schema files.
- `server/agent` may take a `PostgresSaver` or a connection string from the worker. It still must
  not import Hono.

---

## Application invariants (not DB triggers)

Implement these next to the writes, with tests. Do not encode them as triggers in the first PR.

1. Unknown / out-of-scope tool → `tool_result_status = denied`, run may go `failed`. No retry
   from the sandbox on git/API 403.
2. `opening_pr` and `merge_pull_request` only if the latest
   `sandbox_results.verdict` is `pass`.
3. HITL `UPDATE` (later) must include `version` (409 on mismatch).
4. `agent_branch` is always `adamant/{run_id}`.
5. Merge only this run's PR (`runs.pr_number`, head `adamant/{run_id}`), and only
   while its head commit is `pr_publications.head_sha`, the commit pushed after the
   sandbox passed. `merged` is written after that API call succeeds.
   `pull_request.closed` may confirm; it must not merge again.
6. Redact before persist. A test inserts a fake token in tool args and asserts the stored jsonb
   does not contain it.

---

## Who uses this after migrate

| Seat | Then they can                                       |
| ---- | --------------------------------------------------- |
| R3   | insert `queued` runs; `GET /runs` + `GET /activity` |
| R4   | insert `webhook_deliveries` (unique `delivery_id`)  |
| R7   | `PostgresSaver.setup()`; update `runs.status`       |
| R8   | insert `sandbox_results`                            |
| R10  | insert `tool_invocations` / `audit_events`          |
| R1   | enqueue `graph_step`                                |

## First PRs

1. Compose + `server/db` in `@adamant/server` + tables (no `jobs`). Migrate
   twice on a throwaway volume.
2. `server/worker` + graphile-worker; a no-op `graph_step` claims a job.
3. Seed one user + installation + eval `repo_bindings`. `POST /runs` and
   webhooks use that user as `actor_user_id`.

`pnpm typecheck` must pass on `@adamant/server`.
A Postgres CI job can wait.

## Checklist

- [ ] `pg_isready -d "$DATABASE_URL"` is healthy
- [ ] All tables in this file exist; `jobs` does not
- [ ] First SQL migration is committed; second migrate is a no-op
- [ ] No token-shaped columns
- [ ] graphile-worker and `PostgresSaver` are not modeled in Drizzle
