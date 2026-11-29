<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/adamant-logo-dark.svg">
  <img alt="Adamant" src="docs/brand/adamant-logo-light.svg" width="360">
</picture>

### Heal your code as you ship your code.

A desktop workspace for coding agents that keeps your repositories healthy. Adamant
watches CI, proves each fix in a sandbox, opens the pull request and merges it.

![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

<img src="docs/screenshots/workspace.png" alt="Adamant repository workspace with activity and the agent composer" width="900">

</div>

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Repository layout](#repository-layout)
- [Contributing](#contributing)
- [Contributors](#contributors)
- [License](#license)

## Features

- **Self-healing CI.** When a check fails on the default branch, Adamant finds the cause,
  writes a patch, proves it in a sandbox, opens a PR and merges it. You set the daily
  limit, the model and the merge mode for each repository.
- **One composer for every agent.** Run Codex, Claude Code, Cursor or any OpenRouter model
  from the same prompt box, in Agent, Plan, Debug or Multi-task mode.
- **Isolated worktrees.** Agent tasks run in their own Git worktrees, so they never touch
  your checkout.
- **A full workspace.** File explorer, CodeMirror editor, Git changes and staging,
  terminals and a built-in browser, all in one window.
- **Security and performance scans.** Lockfiles are checked against the OSV advisory
  database, and performance scans rank the hot spots in each repository.
- **Live usage.** See each provider's session and weekly limits in the status bar, read
  from the CLIs on your computer.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/home.png" alt="Home screen with the task composer">
      <p align="center"><b>Home</b> · start a task or switch to healing</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/editor.png" alt="File explorer and code editor">
      <p align="center"><b>Editor</b> · file explorer, editor and composer</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/healing.png" alt="Healing settings for a repository">
      <p align="center"><b>Healing</b> · model, fallbacks and daily limit per repository</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/security.png" alt="Security panel showing no vulnerabilities">
      <p align="center"><b>Security</b> · vulnerability scans on open and every night</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/providers.png" alt="Provider settings for Codex">
      <p align="center"><b>Providers</b> · Claude Code, Codex, Cursor and OpenRouter</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/usage.png" alt="Provider usage limits popover">
      <p align="center"><b>Usage</b> · live limits for every provider</p>
    </td>
  </tr>
</table>

## Architecture

Adamant has two halves. The **desktop app** runs agents on your machine. The **hosted
healer** receives GitHub webhooks and repairs failing CI. Both store their state in
PostgreSQL and share their schemas through `@adamant/contract`.

### System overview

```mermaid
flowchart TB
    subgraph Desktop["Adamant desktop · Electron"]
        UI["Renderer<br/>React UI"]
        Main["Main process<br/>windows · Git · terminals"]
        Host["Repository host<br/>task scheduler"]
        UI <-->|"window.adamant<br/>typed IPC"| Main
        Main <--> Host
    end

    Agents["Coding agents<br/>Codex · Claude Code · Cursor · OpenRouter"]
    DB[("PostgreSQL")]

    subgraph Cloud["Hosted healer"]
        API["Hono API"]
        Worker["Worker<br/>heal graph"]
        Sandbox["Docker sandbox"]
        API -->|queue heal| Worker
        Worker --> Sandbox
    end

    GitHub["GitHub<br/>checks · pull requests"]

    Host --> Agents
    Host --> DB
    Main -->|runs · activity| API
    Worker --> DB
    GitHub -->|webhooks| API
    Worker -->|branch · PR · merge| GitHub
```

The renderer never touches the file system, provider keys or the database. It calls the
typed `window.adamant` bridge, and the main process and the repository host do the work.

### How a heal works

A failed check starts a heal. The worker runs a LangGraph state graph and publishes
nothing until the sandbox passes.

```mermaid
flowchart LR
    Fail(["CI check fails"]) --> Retrieve --> Diagnose --> Plan --> Patch
    Patch --> Check{"Sandbox<br/>passes?"}
    Check -->|yes| PR["Open PR"] --> Merge(["Merge"])
    Check -->|no| Retry{"Attempts<br/>left?"}
    Retry -->|yes| Diagnose
    Retry -->|no| Stop(["Give up and report"])
```

Heals push only to `adamant/*` branches, never force-push and merge only the PR they
opened.

### How an agent task runs

```mermaid
sequenceDiagram
    actor You
    participant UI as Renderer
    participant Main as Main process
    participant Host as Repository host
    participant Agent as Agent CLI
    participant DB as PostgreSQL

    You->>UI: Describe a task
    UI->>Main: window.adamant (typed IPC)
    Main->>Host: Start the task
    Host->>DB: Save the task and its commit
    Host->>Agent: Run in its own worktree
    Agent-->>Host: Stream events and changes
    Host-->>UI: Live transcript
    You->>UI: Review the diff
```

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
      <a href="https://github.com/ompatelz"><img src="https://github.com/ompatelz.png?size=96" width="72" alt=""><br><b>ompatelz</b></a><br><sub>@ompatelz</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/Yuvansh1234"><img src="https://github.com/Yuvansh1234.png?size=96" width="72" alt=""><br><b>Yuvansh1234</b></a><br><sub>@Yuvansh1234</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="120">
      <a href="https://github.com/shreya1005881"><img src="https://github.com/shreya1005881.png?size=96" width="72" alt=""><br><b>Shreya Patel</b></a><br><sub>@shreya1005881</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/miss-fat-cooch"><img src="https://github.com/miss-fat-cooch.png?size=96" width="72" alt=""><br><b>Chetan Raghav</b></a><br><sub>@miss-fat-cooch</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/chirag-v007"><img src="https://github.com/chirag-v007.png?size=96" width="72" alt=""><br><b>Chirag Vaghela</b></a><br><sub>@chirag-v007</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/RajKachhadiya-10"><img src="https://github.com/RajKachhadiya-10.png?size=96" width="72" alt=""><br><b>RajKachhadiya-10</b></a><br><sub>@RajKachhadiya-10</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/HarshPatel-404"><img src="https://github.com/HarshPatel-404.png?size=96" width="72" alt=""><br><b>Harsh</b></a><br><sub>@HarshPatel-404</sub>
    </td>
  </tr>
</table>

## License

[MIT](LICENSE) © Aditya Vaish
