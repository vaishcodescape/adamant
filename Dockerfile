# Adamant backend: one image for the API, the worker and the migration job.
# The server runs its TypeScript directly (node --experimental-strip-types), so
# there is no build step: install the server's dependencies, copy the source.

ARG NODE_IMAGE=node:24.11.1-bookworm-slim

# The worker starts sandbox containers through the host's Docker daemon, so it
# needs the docker CLI (not a daemon). Taken from Docker's own CLI image.
FROM docker:28.5.1-cli AS docker-cli

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    CI=true
RUN corepack enable && corepack prepare pnpm@10.12.1 --activate

# Every workspace manifest, so the frozen lockfile matches. Only the server and
# what it depends on (@adamant/contract) are installed: no Electron, no desktop.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY server/package.json server/
COPY packages/contract/package.json packages/contract/
COPY packages/desktop-contract/package.json packages/desktop-contract/
COPY apps/desktop/package.json apps/desktop/
COPY tests/package.json tests/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile --filter "@adamant/server..."

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8787

# git: the worker clones and commits. ca-certificates: GitHub and model APIs.
# tini: forwards SIGTERM so graceful shutdown runs.
RUN apt-get update && \
    apt-get install -y --no-install-recommends git ca-certificates tini && \
    rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

# The installed tree, wherever pnpm put node_modules (hoisted, plus workspace links).
COPY --from=deps /app ./
COPY packages/contract ./packages/contract
COPY server ./server

WORKDIR /app/server
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini", "--"]

# Default: the API. Compose overrides this for the worker and the migration job.
USER node
CMD ["node", "--experimental-strip-types", "api/index.ts"]
