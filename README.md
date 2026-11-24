# Adamant

Adamant is a desktop workspace for coding agents and repository workflows.

## Repository layout

- `apps/desktop`: the Electron app, with `src/main`, `src/preload`, and `src/renderer`.
- `packages/desktop-contract`: the typed desktop API and IPC channel definitions.
- `packages/contract`: domain schemas shared with the backend and agent host.
- `server`: the local agent host and retained API/worker implementation.
- `tests`: automated tests.

Main handles desktop operations, preload exposes the controlled `window.adamant` bridge,
and the React renderer uses that bridge. Shared packages define the contracts between them.

## Development

Set up the PostgreSQL connection and apply the migrations before using local repository features.
See [backend setup](docs/db-and-worker-setup.md).

```sh
pnpm install
pnpm dev
```

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` to validate changes.
See [the tech stack](docs/tech-stack.md) for the architecture and [contribution guide](CONTRIBUTING.md)
for the development workflow.
