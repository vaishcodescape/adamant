<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/adamant-logo-dark.svg">
  <img alt="Adamant" src="docs/brand/adamant-logo-light.svg" width="360">
</picture>

### Heal your code as you ship your code.

A desktop workspace for coding agents that keeps your repositories healthy.<br>
Adamant watches CI/CD Code Performance and Vulnerabilties, proves each fix in a sandbox, then opens the pull request and merges it.

![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

[Features](#features) · [Architecture](#architecture) · [Getting started](#getting-started) ·
[Contributing](#contributing)

<br>

<img src="docs/screenshots/workspace.png" alt="Adamant repository workspace with healing status, activity and the agent composer" width="100%">

</div>

## Features

### Heals failing CI on its own

When a check fails on the default branch, Adamant finds the cause, writes a patch and
proves it in a sandbox. Only then does it open the pull request and merge it.

- **Healing you control.** Choose the model for each repository, the fallbacks to use at
  a usage limit, a daily heal limit and whether Adamant merges its own pull requests.
- **Security and performance scans.** Lockfiles are checked against the OSV advisory
  database when a repository is first opened and again every night. Performance scans
  rank each repository's hot spots.

<p align="center">
  <img src="docs/screenshots/healing.png" width="49%" alt="Heals panel with the healing model, fallbacks and daily limit">
  <img src="docs/screenshots/security.png" width="49%" alt="Security panel after a clean vulnerability scan">
</p>

### One composer for every agent

- **One prompt box.** Run Claude Code, Codex, Cursor or any OpenRouter model in Agent,
  Plan, Debug or Multi-task mode.
- **Isolated worktrees.** Each task runs in its own Git worktree, so agents never touch
  your checkout.
- **A full workspace.** File explorer, CodeMirror editor, Git staging, terminals and a
  built-in browser, all in one window.

<p align="center">
  <img src="docs/screenshots/home.png" width="49%" alt="Home screen with the task composer and current heals">
  <img src="docs/screenshots/editor.png" width="49%" alt="File explorer and code editor next to the composer">
</p>

### Your agents, your accounts

- **Bring your own providers.** Connect Claude Code, Codex, Cursor and OpenRouter with
  the accounts and keys you already have, and pick each one's default model and effort.
- **Live usage.** Each provider's session and weekly limits sit in the status bar. They
  come from the CLIs on your computer, and no credentials are read.

<p align="center">
  <img src="docs/screenshots/providers.png" width="49%" alt="Provider settings for Codex">
  <img src="docs/screenshots/usage.png" width="36%" alt="Usage popover with live limits for each provider">
</p>

## Architecture

Adamant has two halves. The **desktop app** runs coding agents on your computer. The
**hosted healer** receives GitHub webhooks and repairs failing CI. Both keep their state in
PostgreSQL and share their schemas through `@adamant/contract`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg">
  <img alt="Architecture: the Electron renderer, main process and repository host on your computer run coding agents; the hosted API, worker and Docker sandbox heal failing CI on GitHub; both share PostgreSQL" src="docs/diagrams/architecture-light.svg" width="100%">
</picture>

- The renderer never touches the file system, provider keys or the database. It calls the
  typed `window.adamant` bridge, and the main process does the work.
- The repository host is an Electron utility process. It schedules agent tasks, each in its
  own worktree pinned to a commit, and keeps running when the window closes.

### How a heal works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/heal-flow-dark.svg">
  <img alt="Heal flow: a failed check goes through retrieve, diagnose, plan, patch and the sandbox; a pass opens and merges a PR, a failure retries while attempts remain, then gives up and reports" src="docs/diagrams/heal-flow-light.svg" width="100%">
</picture>

The worker runs each heal as a LangGraph state graph and publishes nothing until the
sandbox passes. Heals push only to `adamant/*` branches, never force-push and merge only
the pull request they opened.

More detail: [local orchestration](docs/local-orchestrator.md),
[backend architecture](docs/backend-architecture.md) and [tech stack](docs/tech-stack.md).

## Getting started

You need **Node.js 22.16+**, **pnpm 10+** and a **PostgreSQL** database.

```bash
pnpm install
cp .env.example .env   # then set NEON_DATABASE_URL
pnpm --filter @adamant/server db:migrate
pnpm dev
```

`pnpm dev` starts the renderer with hot reload and opens Electron against the hosted API.
To run the API and worker locally too, set `ADAMANT_API_URL=http://localhost:8787`. See
[backend setup](docs/db-and-worker-setup.md) for details.

| Command          | What it does                                  |
| ---------------- | --------------------------------------------- |
| `pnpm dev`       | Run the desktop app in development            |
| `pnpm typecheck` | Type-check every package and the tests        |
| `pnpm lint`      | Run ESLint                                    |
| `pnpm test`      | Run the test suite                            |
| `pnpm build`     | Build main, preload and renderer bundles      |
| `pnpm package`   | Package the desktop app with electron-builder |

## Repository layout

| Path                        | What lives there                                                     |
| --------------------------- | -------------------------------------------------------------------- |
| `apps/desktop`              | Electron app: `src/main`, `src/preload` and the React `src/renderer` |
| `packages/desktop-contract` | Typed desktop API and IPC channel definitions                        |
| `packages/contract`         | Domain schemas shared by the app, server and agents                  |
| `server/orchestrator`       | Local repository host, task scheduler and agent harnesses            |
| `server/agent`              | Heal graph: retrieve, diagnose, plan, patch, sandbox, PR, merge      |
| `server/api`                | Hono API: GitHub webhooks, runs and activity                         |
| `server/worker`             | graphile-worker jobs that run heals                                  |
| `server/security`           | Lockfile and source scans against the OSV database                   |
| `server/db`                 | Drizzle schema and migrations                                        |
| `tests`                     | Automated tests                                                      |

## Contributing

Branch from `main` (`feat/…`, `fix/…`, `docs/…` or `chore/…`), run the checks and open a
PR. PRs are squash-merged after one approving review. The full workflow is in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Contributors

Thanks to everyone who has built Adamant.

<table>
  <tr>
    <td align="center" width="120">
      <a href="https://github.com/vaishcodescape"><img src="https://github.com/vaishcodescape.png?size=96" width="72" alt=""><br><b>Aditya Vaish</b></a><br><sub>@vaishcodescape</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/Eye-of-God-cyber"><img src="https://github.com/Eye-of-God-cyber.png?size=96" width="72" alt=""><br><b>Niraj Ughareja</b></a><br><sub>@Eye-of-God-cyber</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/madhavthesiya"><img src="https://github.com/madhavthesiya.png?size=96" width="72" alt=""><br><b>Madhav Thesiya</b></a><br><sub>@madhavthesiya</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/ompatelz"><img src="https://github.com/ompatelz.png?size=96" width="72" alt=""><br><b>Om Patel</b></a><br><sub>@ompatelz</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/Yuvansh1234"><img src="https://github.com/Yuvansh1234.png?size=96" width="72" alt=""><br><b>Yuvansh Vaghasiya</b></a><br><sub>@Yuvansh1234</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="120">
      <a href="https://github.com/shreya1005881"><img src="https://github.com/shreya1005881.png?size=96" width="72" alt=""><br><b>Shreya Patel</b></a><br><sub>@shreya1005881</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/chetan-cheetoz"><img src="https://github.com/chetan-cheetoszh.png?size=96" width="72" alt=""><br><b>Chetan Raghav</b></a><br><sub>@chetan-cheeetosz</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/chirag-v007"><img src="https://github.com/chirag-v007.png?size=96" width="72" alt=""><br><b>Chirag Vaghela</b></a><br><sub>@chirag-v007</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/RajKachhadiya-10"><img src="https://github.com/RajKachhadiya-10.png?size=96" width="72" alt=""><br><b>Raj Kachhadiya</b></a><br><sub>@RajKachhadiya-10</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/HarshPatel-404"><img src="https://github.com/HarshPatel-404.png?size=96" width="72" alt=""><br><b>Harsh Patel</b></a><br><sub>@HarshPatel-404</sub>
    </td>
  </tr>
</table>

## License

[MIT](LICENSE) © Aditya Vaish
