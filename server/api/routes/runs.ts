import { HealModelSettingsSchema, HitlDecisionBodySchema } from '@adamant/contract'
import { readHealCatalog } from '../../agent/heal-models.ts'
import { type ProviderLimitStore } from '../../agent/providers/limits.ts'
import { Hono } from 'hono'
import { type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createAuthMiddleware, type AuthVariables } from '../middleware/auth.ts'
import { createRateLimit } from '../middleware/rateLimit.ts'
import {
  createDefaultRunApiStore,
  RunDecisionForbiddenError,
  RunNotAwaitingHitlError,
  RunNotFoundError,
  UnknownRepositoryError,
  type RunApiStore,
} from '../services/runStore.ts'

// The worker passes this to `git fetch` and `git checkout`. Anything but a full
// hex object id could be read as an option, and a short one cannot be fetched.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

// A run request is two short strings. The body is buffered before it is parsed,
// so anything larger is refused unread rather than held in memory.
const MAX_RUN_REQUEST_BYTES = 16 * 1024

// The key is stored verbatim as `runs.idempotency_key` and compared on every
// retry; a client-chosen value has no reason to be longer than this.
const MAX_IDEMPOTENCY_KEY_LENGTH = 255

// Every new run is paid for: model tokens, a sandbox container, GitHub API
// calls. A person starts a handful; a script with a session started any number,
// each with a fresh idempotency key. Per user, not per address, so a shared
// network does not share one budget and a second address does not double it.
const RUN_START_BURST = 10
const RUN_STARTS_PER_MINUTE = 2

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function createRunsRoute(
  store: RunApiStore = createDefaultRunApiStore(),
  requireSession: MiddlewareHandler = createAuthMiddleware(),
  options: {
    limitRunStarts?: MiddlewareHandler
    limits?: ProviderLimitStore
    /** The environment this user's heals run with: their own Cursor key among it. */
    providerEnv?: (userId: string) => Promise<NodeJS.ProcessEnv>
  } = {},
) {
  const route = new Hono<{ Variables: AuthVariables }>()
  route.use('*', requireSession)

  const limitRunStarts =
    options.limitRunStarts ??
    createRateLimit({
      burst: RUN_START_BURST,
      perMinute: RUN_STARTS_PER_MINUTE,
      // After requireSession, so the user is known.
      clientKey: (c) => `user:${String(c.get('userId'))}`,
      message: 'Too many runs started. Try again in a minute.',
    })

  route.get('/models', async (c) => {
    const env = options.providerEnv
      ? await options.providerEnv(String(c.get('userId')))
      : process.env
    return c.json(await readHealCatalog(env, options.limits ? { limits: options.limits } : {}))
  })

  route.post('/', limitRunStarts, bodyLimit({ maxSize: MAX_RUN_REQUEST_BYTES }), async (c) => {
    const key = c.req.header('idempotency-key')
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    // A regex test coerces its argument, so `['<sha>']` passed as a SHA and was
    // stored as a Postgres array literal the worker then handed to git.
    const repositoryId = readString(body?.repositoryId)
    const sourceSha = readString(body?.sourceSha)
    if (!key || !repositoryId || !sourceSha) {
      return c.json({ error: 'Idempotency-Key, repositoryId, and sourceSha are required' }, 400)
    }
    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return c.json(
        { error: `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters` },
        400,
      )
    }
    if (!COMMIT_SHA.test(sourceSha)) {
      return c.json({ error: 'sourceSha must be a full commit SHA' }, 400)
    }
    const modelSettings = HealModelSettingsSchema.safeParse(body?.modelSettings ?? {})
    if (!modelSettings.success)
      return c.json({ error: 'Invalid heal model or reasoning effort' }, 400)
    try {
      const result = await store.create({
        repositoryId,
        sourceSha,
        idempotencyKey: key,
        userId: c.get('userId'),
        ...(body?.modelSettings === undefined ? {} : { modelSettings: modelSettings.data }),
      })
      return c.json({ run: result.run }, result.created ? 202 : 200)
    } catch (error) {
      if (error instanceof UnknownRepositoryError) {
        return c.json({ error: error.message }, 404)
      }
      throw error
    }
  })

  route.get('/', async (c) => c.json({ runs: await store.list(c.get('userId')) }))
  // Stopping only ever makes a run do less, so it needs no budget of its own beyond the session.
  route.post('/:id/stop', async (c) => {
    const result = await store.stop(c.get('userId'), c.req.param('id'))
    return result ? c.json(result) : c.json({ error: 'Run not found' }, 404)
  })
  // A HITL decision is a single write per reviewer action — no separate rate limit beyond auth.
  route.post('/:id/hitl', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = HitlDecisionBodySchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'Invalid request body', details: parsed.error.flatten() }, 400)
    }
    try {
      const result = await store.hitlDecision(c.get('userId'), c.req.param('id'), parsed.data)
      return c.json(result)
    } catch (error) {
      if (error instanceof RunNotFoundError) return c.json({ error: 'Run not found' }, 404)
      if (error instanceof RunDecisionForbiddenError) {
        return c.json({ error: error.message }, 403)
      }
      if (error instanceof RunNotAwaitingHitlError) {
        return c.json({ error: 'Run is not awaiting HITL', status: error.currentStatus }, 409)
      }
      throw error
    }
  })
  // Resuming puts back a heal that ended without a result; it works on the same run and history.
  route.post('/:id/resume', async (c) => {
    const result = await store.resume(c.get('userId'), c.req.param('id'))
    return result ? c.json(result) : c.json({ error: 'Run not found' }, 404)
  })
  route.get('/:id', async (c) => {
    const detail = await store.detail(c.get('userId'), c.req.param('id'))
    return detail ? c.json(detail) : c.json({ error: 'Run not found' }, 404)
  })
  return route
}
