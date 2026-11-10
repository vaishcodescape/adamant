# Backend setup

For the primary local desktop architecture, use `pnpm install` and `pnpm dev`.
Electron starts and supervises the repository host automatically. No database
service or Docker deployment is required. Set `OPENAI_API_KEY` in the environment
used to launch the app for live Deep Agents tasks.

See [Local repository orchestration](local-orchestrator.md) for the durable task
model, typed backend methods, lifecycle and verification boundaries.

## Legacy hosted CI healer

The Hono API and Graphile worker are retained as independent compatibility services.
Use an existing Postgres database; the repository no longer ships Docker deployment
files. Set `DATABASE_URL`, then run:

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
