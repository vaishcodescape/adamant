# Contributing

## Setup

Node.js 22.16+, pnpm 10+ and Postgres.

```bash
pnpm install
cp .env.example .env                        # DATABASE_URL, then the GitHub App and OAuth values
pnpm --filter @adamant/server db:migrate
pnpm dev
```

`pnpm dev` runs the renderer with hot reload and Electron against the hosted API
(`https://srv2150203.hstgr.cloud`). To work on the server, set `ADAMANT_API_URL=http://localhost:8787`
(in `.env` or the shell): `pnpm dev` then also runs the API on that port and the worker (each restarted
when its code changes, output prefixed `[api]` and `[worker]`), and Electron opens once the API
answers. An API already running on that port is used as it is. `ADAMANT_DEV_WORKER=off` keeps the
worker out.

The task list is [docs/tasks.md](docs/tasks.md). Layout and
security: [AGENTS.md](.agents/skills/AGENTS.md) (applies to people as well as agents).

## Workflow

1. **Open or pick an issue** using the bug or feature template.
2. **Branch from `main`:** `feat/…`, `fix/…`, `docs/…` or `chore/…`. Never commit to `main`.
   `adamant/*` is reserved for the agent's own branches.
3. **Commit** with imperative subjects of at most 72 characters (`Add run list IPC method`). Add a
   body when the reason isn't obvious.
4. **Run the checks:**
   ```bash
   pnpm typecheck && pnpm lint && pnpm build
   pnpm format:check
   ```
5. **Open a PR** using the template. Keep it short and only claim what you verified; the
   [`write-pull-request`](.agents/skills/write-pull-request/SKILL.md) skill has the rules and an
   example.

## Polishing the product

Use [the polishing workflow](docs/polishing.md) for evidence-based UX, reliability, provider,
performance and packaging passes. It includes a journey matrix, severity rules, completion gates
and a ready-to-use agent instruction.

## Review and merge

The `adamant-protocols` ruleset ([adamant-protocols.json](adamant-protocols.json)) requires:

- one approving review
- linear history, so PRs are **squash-merged** and the PR title becomes the commit subject
- Copilot code review and CodeQL code scanning

The checked-in ruleset targets the default branch. Repository administrators keep the live GitHub
ruleset aligned with [adamant-protocols.json](adamant-protocols.json).

Reviewers check correctness first, then the security rules in AGENTS.md, then
[docs/performance.md](docs/performance.md) for run-path changes. Style is Prettier and ESLint's
job.

## Using AI coding agents

Claude Code, Cursor and Codex all read `AGENTS.md` and `.agents/skills/`.

You own what you submit. Read every line an agent wrote before opening the PR, and make sure the
description says what you checked, not what the agent says it did.
