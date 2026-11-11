# Product

> Desktop direction: [Local repository orchestration](local-orchestrator.md) is the
> current architecture and implementation plan. The material below documents the
> retained hosted CI-healing compatibility system and its historical roadmap.
> Docker deployment files have been removed; the desktop uses a local SQLite host.

When CI goes red, Adamant proves a fix in a sandbox, opens a PR, and **merges
that PR**. It targets TypeScript repositories on GitHub Actions.

You use it in two places:

| Where            | What it is                            | What you see                                                      |
| ---------------- | ------------------------------------- | ----------------------------------------------------------------- |
| **GitHub**       | A GitHub App (the plugin) on the repo | Always on. Failed checks start a heal. Merged PRs are recorded.   |
| **Your machine** | A CLI                                 | Follows the **hosted** API's heals live, and runs a coding agent. |

The App does **not** run inside GitHub. You install it on the repo; the
**hosted** API and worker stay up and GitHub **pushes events** to them.
That is the continuous check — not a poll loop. Heals run on the hosted
worker, never on the laptop. The CLI follows them, and its own agent works
on your checkout only when you ask it to.

How to build it: [tasks.md](tasks.md). Wiring:
[backend-architecture.md](backend-architecture.md).

## How the GitHub App works

1. Create a GitHub App. Install it on the eval repo (contents + PRs + Actions).
2. Subscribe to `workflow_run`, `pull_request`, `installation`, and
   `installation_repositories`. Webhook URL → the **hosted** API
   (`/webhooks/github`). Use smee/ngrok only when developing the API on a
   laptop. Adding a repository to an existing installation is an
   `installation_repositories` event with action `added`; that writes the
   `repositories` row. `removed` does not delete it.
3. Host API + worker + Postgres and leave them running.
4. On **failed** `workflow_run` → create a run, heal, merge **our** PR.
5. On **merged** `pull_request` → if it is our heal, mark the run `succeeded`.
   If it is any other merge, store the delivery so the CLI can show it.
   A merge alone does **not** start a heal.

Tokens: installation tokens are minted on demand and live only in the
worker's memory until shortly before they expire. Never store one.

## Desktop and API clients

Electron runs the local repository host described in
[Local repository orchestration](local-orchestrator.md). The retained hosted API
accepts authenticated repair requests and exposes runs and activity to API clients.

## Rules

- Push only `refs/heads/adamant/{run_id}`. No force-push. No push to `main`.
- Merge **only** the PR this run opened, after `sandbox_results.verdict = pass`.
- Allowlisted tools, logged with `run_id`. Unknown tools fail closed.
- Do not weaken tests. Infra / secrets / flakes: report and stop.

PR body: **cause**, **evidence**, **fix**, **verified**, **not checked**.

## Later

Electron Heal / inbox / OAuth, HITL before merge, agent-on-your-checkout,
fingerprints, `.adamant.yml`.

| When  | Ships                                                       |
| ----- | ----------------------------------------------------------- |
| Done  | Electron shell and this repo’s CI.                          |
| Now   | App, always-on worker, CLI monitor, one heal **and merge**. |
| Later | Desktop Heal, OAuth, optional HITL.                         |
