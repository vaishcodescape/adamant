import { databaseUrl, directDatabaseUrl } from '../db/url.ts'
import { serve } from '@hono/node-server'
import { runMigrations } from 'graphile-worker'
import { createServerApp, installShutdownHandlers, type ApiType } from './server.ts'

export type { ApiType }

const port = Number(process.env.PORT ?? 8787)
const connectionString = directDatabaseUrl() ?? databaseUrl()

// The API enqueues jobs inside its own transactions, so it needs graphile-worker's
// schema even if no worker has started yet. A webhook that fails here is lost:
// GitHub does not redeliver it. The migration is idempotent and lock-guarded.
if (connectionString) {
  await runMigrations({ connectionString })
}

const app = createServerApp()

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`@adamant/api listening on http://localhost:${info.port}`)
})

// `pnpm dev` shortens this: an open activity stream otherwise holds every restart for the default.
const shutdownTimeoutMs = Number(process.env.ADAMANT_API_SHUTDOWN_TIMEOUT_MS)
installShutdownHandlers(server, shutdownTimeoutMs > 0 ? { timeoutMs: shutdownTimeoutMs } : {})
