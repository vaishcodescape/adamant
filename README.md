# Adamant

A local desktop host for repository agents. Adamant coordinates asynchronous
Deep Agents tasks with a custom TypeScript orchestrator, durable SQLite state,
peer messages, dependency handoffs and isolated Git worktrees.

The desktop owns the infrastructure. Closing a window leaves repository work
running; quitting stops it and reopening recovers interrupted tasks. No Docker,
Postgres service or hosted API is needed for desktop orchestration.

[Architecture and implementation plan](docs/local-orchestrator.md) covers the
contracts, lifecycle, safety boundaries, source research and remaining product work.

## Development

Use Node.js 22.16+ and pnpm 10+. Git is required for repository workspaces.

```bash
pnpm install
OPENAI_API_KEY=<your-key> pnpm dev
```

The model key belongs to the local host environment and never reaches the renderer.
`OPENAI_MODEL` selects the model (default `gpt-6`). The existing renderer is a runtime
shell; the backend is available through explicit typed methods on `window.adamant`.
The repository/task UI is separate product work.

The built-in workflow runs code and test investigators in parallel, then passes
both persisted results to an integrator. Custom workflows can supply up to 32 tasks
with named dependencies and registered harnesses. Four tasks run globally, with
two per repository by default. A task can send bounded messages to active peers.

Local workflows return findings and optional **unverified candidate diffs**. They
cannot execute repository scripts, publish PRs or merge. The retained CI healer
still requires its independent persisted sandbox verdict and tested PR head before
publication; no local task result bypasses that gate.

## Checks

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
```

`pnpm package` builds desktop installers. The utility-process host is bundled with
the app. SQLite lives under Electron's user-data directory, alongside retained task
worktrees; no external state service starts with the app.

## Run only the local backend

```bash
pnpm --silent --filter @adamant/server start:local
```

The headless process accepts JSON-lines requests on stdin and returns correlated
responses on stdout. It uses the same scheduler and persistence as the desktop,
without opening a UI or network listener. Repository pause/resume and concurrency
settings survive restarts. SQLite migrations preserve existing tasks and results.
See the [backend protocol and operations](docs/local-orchestrator.md#backend-operations-without-a-desktop-window)
for requests, limits and state-directory configuration.

## Legacy API and CLI compatibility

`server/api` (Hono), `server/db` (Postgres), `server/worker` (Graphile Worker), and
`tui/` remain available for the original hosted CI repair flow. They are not started
by Electron. The Docker deployment files have been removed. To run these services,
provide an existing Postgres instance and configure the optional validation adapter:

```bash
pnpm --filter @adamant/server db:migrate
pnpm --filter @adamant/server dev
pnpm --filter @adamant/server dev:worker
```

The legacy worker uses Deep Agents. Its sandbox adapter still requires Docker when
invoked; this is independent of the local desktop architecture.

## Configuration

Secrets are split by process on purpose: the API can verify a webhook but cannot call a model or
touch a repository, and the worker does the work but never sees a user session.

| Variable                                                 | Read by     | What it is                                                                                                                           |
| -------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                           | API, worker | Postgres connection string for an existing database. Compose is no longer shipped                                                    |
| `PORT`                                                   | API         | HTTP port, default `8787`                                                                                                            |
| `GITHUB_WEBHOOK_SECRET`                                  | API         | HMAC on every delivery; a bad signature is a 401 and stores nothing                                                                  |
| `GITHUB_APP_SLUG`                                        | API         | Public App slug for the install URL; not a credential                                                                                |
| `GITHUB_OAUTH_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI`     | API         | Enables `/auth/github` and `/login`; all three or the provider stays off                                                             |
| `GOOGLE_OAUTH_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI`     | API         | Same, for `/auth/google`                                                                                                             |
| `OPENAI_API_KEY`, `OPENAI_MODEL`                         | Worker      | Model calls happen here only, never in the API or the Electron shell                                                                 |
| `NEON_AI_GATEWAY_BASE_URL`, `NEON_AI_GATEWAY_TOKEN`      | Worker      | Optional Neon AI Gateway. Both are required together; otherwise the worker uses `OPENAI_API_KEY`                                     |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`                | Worker      | Installation tokens are minted on demand, held in worker memory only, and stored nowhere                                             |
| `ADAMANT_SANDBOX_IMAGE`, `_INSTALL`, `_TEST`, `_PROFILE` | Worker      | What the sandbox runs; `_PROFILE=fixed` turns off project detection                                                                  |
| `ADAMANT_WORKER_CONCURRENCY`, `ADAMANT_WORKSPACE_ROOT`   | Worker      | Heals in flight per process; where run worktrees live                                                                                |
| `ADAMANT_SANDBOX_CACHE_ROOT`, `_MAX_AGE_DAYS`            | Worker      | Package caches, one per repository; default under the workspace root, `none` turns them off; idle ones go after `_MAX_AGE_DAYS` (14) |
| `ADAMANT_API_URL`, `ADAMANT_SESSION`                     | Terminal    | Hosted API origin and session                                                                                                        |
| `ADAMANT_WEBHOOK_PROXY_URL`                              | Launcher    | smee.io channel forwarded to the local API                                                                                           |

`.env.example` lists every value with the same notes.

## HTTP API

| Route                               | Auth                  | Does                                              |
| ----------------------------------- | --------------------- | ------------------------------------------------- |
| `GET /health`                       | none                  | Liveness                                          |
| `POST /webhooks/github`             | `X-Hub-Signature-256` | Store the delivery; a failed build starts one run |
| `GET /auth/{github,google}`         | none, rate-limited    | Browser sign-in                                   |
| `POST /auth/github/cli/*`           | none, rate-limited    | Terminal sign-in confirmed in the browser         |
| `GET /auth/me`, `POST /auth/logout` | session               | Current user; revoke the session                  |
| `POST /runs`                        | session               | Start a run; needs an `Idempotency-Key`           |
| `GET /runs`, `GET /runs/:id`        | session               | List runs; one run with its audit trail           |
| `GET /activity`                     | session               | Server-Sent Events feed for `/watch`              |
| `GET /github/install`               | session               | Public install URL; 503 without the slug          |
| `GET /github/installations/status`  | session               | Whether that owner/name is a bound repository     |

A session arrives as `Authorization: Bearer` or the `adamant_session` cookie, never in the URL.
Postgres stores its SHA-256 only. `/activity` LISTENs on Postgres, so a new row reaches the
terminal in milliseconds, with a one-second poll as the fallback.

## Commands

| Command                       | What it does                           |
| ----------------------------- | -------------------------------------- |
| `pnpm test`                   | Node's test runner over `tests/`       |
| `pnpm typecheck`, `pnpm lint` | `tsc --noEmit`; ESLint                 |
| `pnpm format:check`           | Prettier                               |
| `pnpm build`                  | Production bundles for every package   |
| `pnpm dev`                    | Electron app and local repository host |
| `pnpm adamant [command]`      | The terminal                           |
| `pnpm package`                | Desktop installers in `release/`       |

Backend scripts run through `pnpm --filter @adamant/server <script>`: `dev` / `start` (API),
`dev:worker` / `start:worker`, `db:generate`, `db:migrate`, `db:studio`, and
`session:create [username]`.

## Layout

```
contract/          @adamant/contract: zod schemas shared by API and worker
server/            @adamant/server: one package.json, one tsconfig.json
  api/             Hono: webhooks, auth, runs, activity
  db/              Drizzle schema and migrations
  worker/          graphile-worker: graph_step, GitHub sync, sandbox warm-up
  agent/           heal graph, model steps and tools; no HTTP
  sandbox/         Docker runner
tui/               adamant terminal (Rust, ratatui)
electron/          desktop shell (main, preload, renderer, shared types)
tests/             node:test suites, one folder per area
docs/              design docs
scripts/adamant    local API + worker, then the terminal
.agents/skills/    task instructions for coding agents
```

`server/api` does not import `server/agent`, and `server/agent` does not import Hono. The
worker is the only process that holds both.

## Safety rails

These are invariants, not defaults. [AGENTS.md](AGENTS.md) is the version reviewers check against.

- The agent pushes exactly one ref, `refs/heads/adamant/{run_id}`. No force-push, no push to a
  default branch. The adapter sets the refspec; the model does not.
- It may merge only the PR that run opened, and only after reading a passing `sandbox_results`
  row back from the table. Push and open-PR use the same gate.
- Every tool is allowlisted and logged with its `run_id`. Unknown calls fail closed.
- GitHub installation tokens are minted on demand, reused only from worker memory until shortly
  before they expire, and kept out of the terminal, checkpoints, prompts, logs, the database and
  the sandbox.
- The sandbox runs one container per command and destroys it: network off during tests, no
  Docker socket, dropped capabilities, read-only `.git`, and memory, CPU, PID and time limits.
- The Electron renderer is untrusted: context isolation, no Node integration, a typed bridge
  with every argument validated in main, and no direct calls to the backend.

Infra failures, missing secrets and flakes are reported and the run stops. Tests are never
weakened to get a green build.

## Docs

| Doc                                                          | Covers                              |
| ------------------------------------------------------------ | ----------------------------------- |
| [docs/product.md](docs/product.md)                           | What we're building, and for whom   |
| [docs/tasks.md](docs/tasks.md)                               | Task list                           |
| [docs/backend-architecture.md](docs/backend-architecture.md) | API, worker, agent, GitHub, sandbox |
| [docs/database.md](docs/database.md)                         | Postgres schema                     |
| [docs/db-and-worker-setup.md](docs/db-and-worker-setup.md)   | Running the backend locally         |
| [docs/tech-stack.md](docs/tech-stack.md)                     | Stack, and why each piece           |
| [docs/performance.md](docs/performance.md)                   | Speed rules for the run path        |
| [docs/glossary.md](docs/glossary.md)                         | Words the other docs use            |
| [CONTRIBUTING.md](CONTRIBUTING.md)                           | Branches, commits, review, merge    |
| [AGENTS.md](AGENTS.md)                                       | Rules for agents and reviewers      |

## Why "Adamant"?

Wolverine's adamantium skeleton makes him nearly indestructible. It also slowly poisons him.

AI carries the same contradiction. It makes us feel superhuman, and if we lean on it for every
answer it quietly weakens what it was meant to strengthen: independent thought, curiosity,
problem-solving. The name is a reminder that every powerful tool has a cost when used without
restraint.

**Use the power. Don't let the power use you.**

## Contributing

Branch from `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`. Never commit to `main`, and
leave `adamant/*` to the agent. Run the checks above, then open a PR with the template.
[CONTRIBUTING.md](CONTRIBUTING.md) has the review and merge flow. Claude Code, Cursor and Codex
read [AGENTS.md](AGENTS.md) and `.agents/skills/`; you still own what you submit.

## License

[MIT](LICENSE) © vaishcodescape
