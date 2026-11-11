# Tech stack

> Desktop direction: [Local repository orchestration](local-orchestrator.md) is the
> current architecture and implementation plan. The material below documents the
> retained hosted CI-healing compatibility system and its historical roadmap.
> Docker deployment files have been removed; the desktop uses a local SQLite host.

What we chose and why. Task list: [tasks.md](tasks.md). Design:
[backend-architecture.md](backend-architecture.md).

`@adamant/server` has the Hono API (health, runs, activity, GitHub webhooks),
Drizzle schema, a graphile-worker process, the LangGraph code in `server/agent`, and a Docker
sandbox runner. The worker's `graph_step` invokes `compileDeepHealGraph` with
`thread_id = run_id`. The `adamant` terminal in `tui/` is a Rust (ratatui) client of
the hosted API with its own coding agent (OpenAI Responses API, local tools).

## TypeScript everywhere

API, workers, and agent share one pnpm workspace and one CI job. The terminal is the exception: a
Rust crate in `tui/`, outside the workspace and not yet in CI.
Schemas live in `@adamant/contract` and are imported, not copied.

Deep Agents handles investigation, planning, scratch notes, read-only delegation,
and sandbox feedback within one repair conversation. LangGraph.js has the pieces we need (state graph, interrupts, Postgres
checkpoints). If it gets in the way, drive the same loop from `runs.status`.

## Components

| Piece                 | Choice                                                              | Notes                                                                                          |
| --------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| HTTP API              | [Hono](https://hono.dev) on `@hono/node-server`                     | Webhooks + CLI (`GET /runs`, `/activity`); raw body for HMAC                                   |
| CLI                   | Rust: ratatui + crossterm, in `tui/`                                | Full-screen agent and heal feed; HTTPS to hosted API; user's own model key, no GitHub token    |
| Validation / contract | `zod`, via `@hono/zod-validator`                                    | One schema package shared by API, workers and app                                              |
| GitHub App + webhooks | `@octokit/app`, `@octokit/webhooks`                                 | Installation tokens minted on demand, held in worker memory only; webhook signature checks     |
| Database              | PostgreSQL with Drizzle ORM                                         | Migrations checked in                                                                          |
| Job queue             | `graphile-worker`                                                   | Postgres `SKIP LOCKED` plus `LISTEN/NOTIFY` for instant pickup                                 |
| Agent graph           | `@langchain/langgraph` + `@langchain/langgraph-checkpoint-postgres` | `thread_id = run_id`; the graph does not `interrupt()` for a human                             |
| LLM                   | `deepagents` + `@langchain/openai`                                  | `OPENAI_API_KEY`; model and effort per step — see [performance.md](performance.md#model-calls) |
| Sandbox               | `docker` CLI via `child_process`                                    | One container per job, as in the architecture doc                                              |

`graphile-worker` manages its own job tables, so it replaces the hand-designed `jobs` table in the
architecture doc. Run state stays in `runs`.

### Why Hono

Small, typed, reads the raw body (webhook HMAC), easy SSE later. The API only
auths and enqueues. Workers do the real work.

```ts
const app = new Hono().post('/runs', zValidator('json', CreateRunSchema), async (c) => {
  const run = await createRun(c.req.valid('json'))
  return c.json({ runId: run.id }, 202)
})
```

Fallback: Fastify. Skip NestJS and Express.

Clients today: GitHub webhooks and the `adamant` terminal against the hosted
API. Electron can import `typeof app` later via `hc<ApiType>`.

## Layout

```
contract/           shared zod schemas
electron/           desktop shell (Heal UI later)
server/             @adamant/server — one package.json and one tsconfig.json
  api/              Hono: webhooks, runs, /activity
  db/               Drizzle; drizzle.config.ts lives here
  worker/           graphile-worker
  agent/            LangGraph + tools; no HTTP
  sandbox/          Docker runner
  shared/           redaction and diff counting, for the API and the agent
tui/                adamant terminal (Rust, ratatui)
```

`server` is the backend workspace package in `pnpm-workspace.yaml`.

1. `server/agent` **must not import Hono.** The worker imports it. `server/api`
   does not import `server/agent`.
2. The CLI (and later Electron **main**) call the **hosted** API. Neither
   holds GitHub or OpenAI secrets.
