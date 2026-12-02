import { databaseUrl, directDatabaseUrl } from '../db/url.ts'
import { createRepositoryHealSettingsRoute } from './routes/repositoryHealSettings.ts'
import { createRepositoryHealSettingsStore } from './services/repositoryHealSettings.ts'
import { createSecurityRoute } from './routes/security.ts'
import { createConflictsRoute } from './routes/conflicts.ts'
import { createPostgresConflictStore } from './services/conflictStore.ts'
import { Hono, type MiddlewareHandler } from 'hono'
import { createNeonApp } from '../neon/app.ts'

import { createDb, type Db } from '../db/client.ts'
import { createApp, resourceNames } from './app.ts'
import { createAuthMiddleware } from './middleware/auth.ts'
import { type AuthenticatedSession } from './services/authService.ts'
import { createActivityRoute } from './routes/activity.ts'
import { createAuthRoute, type OAuthConfig } from './routes/auth.ts'
import {
  createGithubInstallRoute,
  createGithubInstallUnavailableRoute,
} from './routes/githubInstall.ts'
import { createWebCorsMiddleware } from './cors.ts'
import { installErrorHandlers } from './errors.ts'
import { createRunsRoute } from './routes/runs.ts'
import { createPostgresLimitStore } from './services/providerLimits.ts'
import { createSettingsRoute } from './routes/settings.ts'
import { createProviderCredentialsRoute } from './routes/providerCredentials.ts'
import { createPostgresCredentialStore, credentialEnv } from '../shared/provider-credentials.ts'
import {
  createActivityService,
  listenForActivity,
  type ActivityService,
} from './services/activityService.ts'
import {
  createMemoryRunApiStore,
  createPostgresRunApiStore,
  type RunApiStore,
} from './services/runStore.ts'
import { enqueueGithubSync, throttle } from './services/jobs.ts'
import { findInstalledRepository, listInstalledRepositories } from './services/repositoryLookup.ts'
import { visibleActivity } from './services/repositoryAccess.ts'
import { createPostgresSettingsStore } from './services/settingsStore.ts'
import { createWebhookService } from './services/webhookService.ts'
import { createPostgresWebhookStore } from './services/webhookStore.ts'
import { createGithubWebhookRoute } from './webhooks/github.ts'

/**
 * Auth is applied here per resource (looping resourceNames so a new resource
 * cannot ship unauthenticated by omission). GitHub calls /webhooks/github with
 * its own signature, and /health stays open for infra checks.
 *
 * With a database, /runs is the Postgres-backed router and the in-memory
 * schema CRUD is not mounted: its rows never reach Postgres, its maps grow
 * without bound, and its POST /audit-events would publish forged events to
 * every `adamant watch`. Without a database the CRUD is the local stand-in,
 * except /runs, which keeps the CLI's contract through an in-memory store.
 */
export type ServerOptions = {
  database?: Db
  oauthConfig?: OAuthConfig
  fetch?: typeof globalThis.fetch
  activityService?: ActivityService
  /** Tests inject a session lookup. Production uses the database. */
  authenticate?: (token: string) => Promise<AuthenticatedSession | null>
}

function readOAuthConfig(): OAuthConfig {
  const provider = (name: 'GITHUB' | 'GOOGLE') => {
    const clientId = process.env[`${name}_OAUTH_CLIENT_ID`]
    const clientSecret = process.env[`${name}_OAUTH_CLIENT_SECRET`]
    const redirectUri = process.env[`${name}_OAUTH_REDIRECT_URI`]
    return clientId && clientSecret && redirectUri
      ? { clientId, clientSecret, redirectUri }
      : undefined
  }

  const github = provider('GITHUB')
  const google = provider('GOOGLE')
  return {
    ...(github ? { github } : {}),
    ...(google ? { google } : {}),
  }
}

const alreadyAuthenticated: MiddlewareHandler = async (_c, next) => {
  await next()
}

/** The CLI polls every 2 s while it waits on an install; GitHub need not be read as often. */
const SYNC_REQUEST_INTERVAL_MS = 10_000

/**
 * The API's pool is bounded in time as well as size: a request waits at most this long for a
 * connection and a query at most this long for its answer, so a burst of slow work turns into
 * 503s the app backs off from rather than a queue that never drains.
 */
const DB_CONNECTION_TIMEOUT_MS = 10_000
const DB_QUERY_TIMEOUT_MS = 30_000

function apiPoolOptions() {
  const max = Number(process.env.ADAMANT_API_DB_POOL_MAX)
  return {
    ...(Number.isInteger(max) && max > 0 ? { maxConnections: max } : {}),
    connectionTimeoutMs: DB_CONNECTION_TIMEOUT_MS,
    queryTimeoutMs: DB_QUERY_TIMEOUT_MS,
  }
}

export function createServerApp(runStore?: RunApiStore, options: ServerOptions = {}) {
  const app = new Hono()
  installErrorHandlers(app)
  // Browser SPA on Vercel (and listed origins) may call the API with a Bearer session.
  app.use('*', createWebCorsMiddleware())
  const url = databaseUrl()
  const directUrl = directDatabaseUrl()
  const database = options.database ?? (url ? createDb(url, apiPoolOptions()) : undefined)
  const authMiddleware = createAuthMiddleware({
    ...(database ? { database } : {}),
    ...(options.authenticate ? { authenticate: options.authenticate } : {}),
  })
  const resolvedActivityService =
    options.activityService ??
    createActivityService({
      ...(database
        ? {
            database,
            changes: listenForActivity(database.$client, {
              ...(!options.database && directUrl ? { directUrl } : {}),
            }),
          }
        : {}),
    })
  const resolvedRunStore =
    runStore ??
    (database
      ? createPostgresRunApiStore(database)
      : createMemoryRunApiStore({ activity: resolvedActivityService }))

  for (const name of [...resourceNames, 'activity']) {
    app.use(`/${name}`, authMiddleware)
    app.use(`/${name}/*`, authMiddleware)
  }

  // The loop above already authenticated /runs; a second pass would repeat
  // the session lookup on every request.
  app.route(
    '/runs',
    createRunsRoute(
      resolvedRunStore,
      alreadyAuthenticated,
      database
        ? {
            limits: createPostgresLimitStore(database),
            providerEnv: credentialEnv(createPostgresCredentialStore(database)),
          }
        : {},
    ),
  )

  // Outer middleware authenticates. The route's own middleware is a no-op so
  // the session lookup does not run twice. Without Postgres, 404 would mean
  // "not installed yet" and the CLI would poll an in-memory row forever.
  app.use('/github', authMiddleware)
  app.use('/github/*', authMiddleware)
  app.use('/settings', authMiddleware)
  app.use('/settings/*', authMiddleware)
  app.use('/providers', authMiddleware)
  app.use('/providers/*', authMiddleware)
  app.use('/repositories', authMiddleware)
  app.use('/repositories/*', authMiddleware)
  if (database) {
    app.route(
      '/providers',
      createProviderCredentialsRoute(
        createPostgresCredentialStore(database),
        alreadyAuthenticated,
        {
          ...(options.fetch ? { fetch: options.fetch } : {}),
        },
      ),
    )
    app.route(
      '',
      createSecurityRoute({
        db: database,
        webhookStore: createPostgresWebhookStore(database),
      }),
    )
    app.route('', createConflictsRoute(createPostgresConflictStore(database)))
    app.route(
      '/github',
      createRepositoryHealSettingsRoute(createRepositoryHealSettingsStore(database)),
    )
    app.route(
      '/github',
      createGithubInstallRoute(
        {
          findRepository: (owner, name, userId) =>
            findInstalledRepository(database, owner, name, userId),
          listRepositories: (userId) => listInstalledRepositories(database, userId),
          readAppSlug: () => process.env.GITHUB_APP_SLUG,
          requestSync: throttle(() => enqueueGithubSync(database), SYNC_REQUEST_INTERVAL_MS),
        },
        alreadyAuthenticated,
      ),
    )
    app.route(
      '/settings',
      createSettingsRoute(createPostgresSettingsStore(database), alreadyAuthenticated),
    )
    app.route(
      '/auth',
      createAuthRoute(database, options.oauthConfig ?? readOAuthConfig(), {
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
    )
    app.get('/health', (c) => c.json({ status: 'ok' }))
  } else {
    app.route('/github', createGithubInstallUnavailableRoute(alreadyAuthenticated))
    app.route('', createSecurityRoute({}))
    app.route('', createConflictsRoute(undefined))
    // Without Postgres no heal runs, so there is no merge to decide.
    app.all('/settings', (c) =>
      c.json({ error: 'Settings need the hosted API with Postgres.' }, 503),
    )
    app.all('/providers/*', (c) =>
      c.json({ error: 'Provider keys need the hosted API with Postgres.' }, 503),
    )
    createApp(undefined, app, resolvedActivityService, ['runs'])
  }

  if (database && process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_JWKS_URL) {
    const secret = process.env.NEON_REALTIME_SECRET
    app.route(
      '/cloud',
      createNeonApp({
        pool: database.$client,
        authBaseUrl: process.env.NEON_AUTH_BASE_URL,
        jwksUrl: process.env.NEON_AUTH_JWKS_URL,
        databaseName: decodeURIComponent(
          new URL(url ?? 'postgres://localhost/adamant').pathname.slice(1),
        ),
        ...(secret ? { realtimeSecret: secret } : {}),
      }),
    )
  }

  // One pool per process: the webhook store reuses the server's database.
  app.route(
    '/webhooks/github',
    createGithubWebhookRoute(
      database ? createWebhookService({ store: createPostgresWebhookStore(database) }) : undefined,
    ),
  )
  app.route(
    '/activity',
    createActivityRoute(
      resolvedActivityService,
      database
        ? { filterEvents: (userId, events) => visibleActivity(database, userId, events) }
        : {},
    ),
  )

  return app
}

export type ApiType = ReturnType<typeof createServerApp>

/** The parts of `node:http.Server` a shutdown needs; HTTP/2 servers lack the last two. */
export type ClosableServer = {
  close(callback?: (error?: Error) => void): unknown
  closeIdleConnections?(): void
  closeAllConnections?(): void
}

export type ShutdownOptions = {
  /** How long in-flight requests and open streams get before they are cut. */
  timeoutMs?: number
  exit?: (code: number) => void
}

// Orchestrators send SIGTERM and wait about 30 s before SIGKILL; leave margin.
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000

/**
 * Stops accepting connections, lets in-flight requests finish, then exits.
 * `/activity` streams never finish on their own, so whatever is still open
 * at the deadline is cut; node-server aborts those streams, which unsubscribes
 * them. Without this a SIGTERM killed the process mid-webhook, and GitHub does
 * not redeliver on its own.
 */
export function shutdownGracefully(server: ClosableServer, options: ShutdownOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS
  const exit = options.exit ?? ((code: number) => process.exit(code))
  let finished = false
  const finish = (code: number) => {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    exit(code)
  }
  const deadline = setTimeout(() => {
    server.closeAllConnections?.()
    finish(0)
  }, timeoutMs)
  deadline.unref()

  server.close((error) => finish(error ? 1 : 0))
  // Keep-alive connections with no request in flight would otherwise hold
  // `close` open until the client's idle timeout.
  server.closeIdleConnections?.()
}

export function installShutdownHandlers(server: ClosableServer, options: ShutdownOptions = {}) {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => shutdownGracefully(server, options))
  }
}
