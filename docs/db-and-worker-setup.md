# Backend setup

Electron runs the repository host on your machine and stores workflow state in
PostgreSQL. Set `NEON_DATABASE_URL` in `.env` or `.env.local` to your database
connection string. `DATABASE_URL` is also accepted. For a Neon pooled connection,
the host derives the direct connection URL from the pooler hostname. Set
`NEON_DATABASE_URL_UNPOOLED` if your direct connection needs a different URL.

```bash
pnpm install
pnpm --filter @adamant/server db:migrate
pnpm dev
```

`pnpm start` loads the same configuration and runs the built desktop app. For an
installed build, set the database variables in the app's launch environment.
Live Codex CLI turns use the CLI login on this machine.

See [Local repository orchestration](local-orchestrator.md) for the durable task
model, typed backend methods, lifecycle and verification boundaries.

## Legacy hosted CI healer

The Hono API and Graphile worker run as independent services. Set the database
connection as above, then run:

```bash
pnpm --filter @adamant/server db:migrate
pnpm --filter @adamant/server dev
pnpm --filter @adamant/server dev:worker
```

The CI healer's original Docker validation adapter remains optional and requires a
separate Docker daemon if used. It is never invoked by desktop tasks. A candidate
local diff does not create a passing sandbox record or authorize a PR or merge.

## Directory boundaries

- `server/db` — Drizzle schema and `createDb`. Does not import Hono or
  `server/agent`.
- `server/api` — Hono. Does not import `server/agent`.
- `server/worker` — graphile-worker bootstrap. `graph_step` loads the run and
  invokes `compileDeepHealGraph` with `thread_id = run_id`.
- `server/agent` — Deep Agents repair inside a LangGraph workflow. Must not import Hono.
- `server/sandbox` — runs `docker` for one container per job.
- `server/orchestrator` — local desktop scheduler. Does not start the CI healer.
