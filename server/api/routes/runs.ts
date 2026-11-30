import {
  EscalateRunBodySchema,
  HealExecutionTargetSchema,
  HealModelSettingsSchema,
  HitlDecisionBodySchema,
  IngestAuditEventsRequestSchema,
  PublishLocalRunRequestSchema,
  RunControlBodySchema,
  RunListQuerySchema,
  RunStatusSchema,
  SetLocalRunKindRequestSchema,
  type RunControlBody,
  type RunListQuery,
  type RunStatus,
} from '@adamant/contract'
import { createSingleFlight } from '../services/singleFlight.ts'
import { readHealCatalog } from '../../agent/heal-models.ts'
import { type ProviderLimitStore } from '../../agent/providers/limits.ts'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createAuthMiddleware, type AuthVariables } from '../middleware/auth.ts'
import { createRateLimit } from '../middleware/rateLimit.ts'
import {
  createDefaultRunApiStore,
  IngestEventsError,
  PublishLocalRunError,
  RunDecisionForbiddenError,
  RunNotAwaitingHitlError,
  RunNotEscalateableError,
  RunNotFoundError,
  RunRepairMetadataError,
  RunVersionConflictError,
  UnknownRepositoryError,
  type RunApiStore,
} from '../services/runStore.ts'
import { CORRELATION_ID_HEADER, extractCorrelationIdFromHeaders } from '../../shared/correlation.ts'
import { filterAndPaginateRuns } from '../services/run-telemetry.ts'

// The worker passes this to `git fetch` and `git checkout`. Anything but a full
// hex object id could be read as an option, and a short one cannot be fetched.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

// A run request is two short strings. The body is buffered before it is parsed,
// so anything larger is refused unread rather than held in memory.
const MAX_RUN_REQUEST_BYTES = 16 * 1024

// The key is stored verbatim as `runs.idempotency_key` and compared on every
// retry; a client-chosen value has no reason to be longer than this.
const MAX_IDEMPOTENCY_KEY_LENGTH = 255

/** Server-side triggers; POST /repositories/:id/conflicts/resolve is the way to ask for one. */
const RESERVED_KEY_PREFIXES = ['conflict:', 'security:']

// Every new run is paid for: model tokens, a sandbox container, GitHub API
// calls. A person starts a handful; a script with a session started any number,
// each with a fresh idempotency key. Per user, not per address, so a shared
// network does not share one budget and a second address does not double it.
const RUN_START_BURST = 10
const RUN_STARTS_PER_MINUTE = 2
const RUN_RESUME_BURST = 10
const RUN_RESUMES_PER_MINUTE = 4

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function createRunsRoute(
  store: RunApiStore = createDefaultRunApiStore(),
  requireSession: MiddlewareHandler = createAuthMiddleware(),
  options: {
    limitRunStarts?: MiddlewareHandler
    limitRunResumes?: MiddlewareHandler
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
  const limitRunResumes =
    options.limitRunResumes ??
    createRateLimit({
      burst: RUN_RESUME_BURST,
      perMinute: RUN_RESUMES_PER_MINUTE,
      clientKey: (c) => `resume:${String(c.get('userId'))}`,
      message: 'Too many run resumes requested. Try again in a minute.',
    })

  // Reading the catalog asks each provider for its models, which can mean running a CLI. Two
  // windows (or one that reconnects) asking at once share the one read.
  const catalogOnce = createSingleFlight()
  route.get('/models', async (c) => {
    const userId = String(c.get('userId'))
    return c.json(
      await catalogOnce(userId, async () => {
        const env = options.providerEnv ? await options.providerEnv(userId) : process.env
        return readHealCatalog(env, options.limits ? { limits: options.limits } : {})
      }),
    )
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
    // These keys mark a run as a conflict or vulnerability repair, which only the server queues
    // with the repair it needs. Here one became a `conflict` run that was really a plain heal.
    if (RESERVED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      return c.json({ error: 'That Idempotency-Key prefix is reserved for Adamant.' }, 400)
    }
    const modelSettings = HealModelSettingsSchema.safeParse(body?.modelSettings ?? {})
    if (!modelSettings.success)
      return c.json({ error: 'Invalid heal model or reasoning effort' }, 400)
    // execution defaults to 'worker' — existing callers that omit it keep current behaviour.
    const executionParsed = HealExecutionTargetSchema.safeParse(body?.execution ?? 'worker')
    if (!executionParsed.success) {
      return c.json({ error: "execution must be 'worker' or 'local'" }, 400)
    }
    const correlationId = extractCorrelationIdFromHeaders(c.req.raw.headers)
    try {
      const result = await store.create({
        repositoryId,
        sourceSha,
        idempotencyKey: key,
        userId: c.get('userId'),
        execution: executionParsed.data,
        ...(body?.modelSettings === undefined ? {} : { modelSettings: modelSettings.data }),
        ...(correlationId ? { correlationId } : {}),
      })
      if (correlationId) c.header(CORRELATION_ID_HEADER, correlationId)
      return c.json({ run: result.run }, result.created ? 202 : 200)
    } catch (error) {
      if (error instanceof UnknownRepositoryError) {
        return c.json({ error: error.message }, 404)
      }
      throw error
    }
  })

  const INVALID_IF_MATCH = 'If-Match must be a single run version number'

  /** The run version in `If-Match`; 'invalid' when the header is present but is not one. */
  function parseExpectedVersionHeader(c: Context): number | undefined | 'invalid' {
    const raw = c.req.header('if-match')
    if (raw === undefined || raw.trim().length === 0) return undefined
    const cleaned = raw.trim().replace(/^"|"$/g, '')
    if (!/^\d+$/.test(cleaned)) return 'invalid'
    return Number.parseInt(cleaned, 10)
  }

  async function parseOptionalControlBody(
    c: Context,
  ): Promise<{ ok: true; data: RunControlBody } | { ok: false; error: string }> {
    const raw = await c.req.text()
    const headerVersion = parseExpectedVersionHeader(c)
    if (headerVersion === 'invalid') return { ok: false, error: INVALID_IF_MATCH }
    if (raw.trim().length === 0) {
      return {
        ok: true,
        data: headerVersion !== undefined ? { expectedVersion: headerVersion } : {},
      }
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return { ok: false, error: 'Malformed JSON body' }
    }
    const parsed = RunControlBodySchema.safeParse(json)
    if (!parsed.success) {
      return { ok: false, error: 'Invalid control request body' }
    }
    return {
      ok: true,
      data: {
        ...parsed.data,
        ...(parsed.data.expectedVersion === undefined && headerVersion !== undefined
          ? { expectedVersion: headerVersion }
          : {}),
      },
    }
  }

  function parseListQuery(c: Context): {
    usePageShape: boolean
    query: RunListQuery | undefined
    invalid?: string
  } {
    const statusParams = c.req.queries('status') ?? []
    const repositoryId = c.req.query('repositoryId')?.trim()
    const q = c.req.query('q')?.trim()
    const from = c.req.query('from')?.trim()
    const to = c.req.query('to')?.trim()
    const limitRaw = c.req.query('limit')
    const offsetRaw = c.req.query('offset')
    const includeMeta = c.req.query('includeMeta')

    const hasAny =
      statusParams.length > 0 ||
      Boolean(repositoryId) ||
      Boolean(q) ||
      Boolean(from) ||
      Boolean(to) ||
      limitRaw !== undefined ||
      offsetRaw !== undefined ||
      includeMeta !== undefined

    if (!hasAny) {
      return { usePageShape: false, query: undefined }
    }

    const statuses: RunStatus[] = []
    for (const item of statusParams) {
      for (const part of item.split(',')) {
        const trimmed = part.trim()
        if (!trimmed) continue
        const parsedStatus = RunStatusSchema.safeParse(trimmed)
        if (!parsedStatus.success) {
          return {
            usePageShape: true,
            query: undefined,
            invalid: `Invalid status filter '${trimmed}'`,
          }
        }
        if (!statuses.includes(parsedStatus.data)) statuses.push(parsedStatus.data)
      }
    }

    const candidate: Record<string, unknown> = {}
    if (statuses.length > 0) candidate.status = statuses
    if (repositoryId) candidate.repositoryId = repositoryId
    if (q) candidate.q = q
    if (from) candidate.from = from
    if (to) candidate.to = to
    if (limitRaw !== undefined) {
      const parsedLimit = Number(limitRaw)
      if (!Number.isInteger(parsedLimit)) {
        return { usePageShape: true, query: undefined, invalid: 'Invalid limit parameter' }
      }
      candidate.limit = parsedLimit
    }
    if (offsetRaw !== undefined) {
      const parsedOffset = Number(offsetRaw)
      if (!Number.isInteger(parsedOffset)) {
        return { usePageShape: true, query: undefined, invalid: 'Invalid offset parameter' }
      }
      candidate.offset = parsedOffset
    }

    const parsed = RunListQuerySchema.safeParse(candidate)
    if (!parsed.success) {
      return {
        usePageShape: true,
        query: undefined,
        invalid: parsed.error.issues[0]?.message ?? 'Invalid query parameters',
      }
    }
    return { usePageShape: true, query: parsed.data }
  }

  route.get('/', async (c) => {
    const parsed = parseListQuery(c)
    if (parsed.invalid) {
      return c.json({ error: parsed.invalid }, 400)
    }
    const userId = c.get('userId')
    if (!parsed.usePageShape) {
      return c.json({ runs: await store.list(userId) })
    }
    const page = store.listPage
      ? await store.listPage(userId, parsed.query)
      : filterAndPaginateRuns(await store.list(userId, parsed.query), parsed.query)
    return c.json(page)
  })
  // Stopping only ever makes a run do less, so it needs no budget of its own beyond the session.
  route.post('/:id/stop', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const control = await parseOptionalControlBody(c)
    if (!control.ok) return c.json({ error: control.error }, 400)
    try {
      const result = await store.stop(c.get('userId'), c.req.param('id'), control.data)
      return result ? c.json(result) : c.json({ error: 'Run not found' }, 404)
    } catch (error) {
      if (error instanceof RunDecisionForbiddenError) return c.json({ error: error.message }, 403)
      if (error instanceof RunVersionConflictError) {
        return c.json(
          {
            error: error.message,
            expectedVersion: error.expectedVersion,
            actualVersion: error.actualVersion,
          },
          409,
        )
      }
      throw error
    }
  })
  // Maintainer escalation pauses/hands active healing to human supervision with an auditable reason.
  route.post('/:id/escalate', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    if (!store.escalate) {
      return c.json({ error: 'Escalation is not supported by this run store' }, 501)
    }
    const body = await c.req.json().catch(() => null)
    const parsed = EscalateRunBodySchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'Invalid request body', details: parsed.error.flatten() }, 400)
    }
    const headerVersion = parseExpectedVersionHeader(c)
    if (headerVersion === 'invalid') return c.json({ error: INVALID_IF_MATCH }, 400)
    const escalateBody =
      parsed.data.expectedVersion === undefined && headerVersion !== undefined
        ? { ...parsed.data, expectedVersion: headerVersion }
        : parsed.data
    try {
      const result = await store.escalate(c.get('userId'), c.req.param('id'), escalateBody)
      return c.json(result)
    } catch (error) {
      if (error instanceof RunNotFoundError) return c.json({ error: 'Run not found' }, 404)
      if (error instanceof RunDecisionForbiddenError) return c.json({ error: error.message }, 403)
      if (error instanceof RunNotEscalateableError) {
        return c.json({ error: error.message, status: error.currentStatus }, 409)
      }
      if (error instanceof RunVersionConflictError) {
        return c.json(
          {
            error: error.message,
            expectedVersion: error.expectedVersion,
            actualVersion: error.actualVersion,
          },
          409,
        )
      }
      throw error
    }
  })
  // A HITL decision is a single write per reviewer action — no separate rate limit beyond auth.
  route.post('/:id/hitl', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = HitlDecisionBodySchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'Invalid request body', details: parsed.error.flatten() }, 400)
    }
    const expectedVersion = parseExpectedVersionHeader(c)
    if (expectedVersion === 'invalid') return c.json({ error: INVALID_IF_MATCH }, 400)
    try {
      const result = await store.hitlDecision(
        c.get('userId'),
        c.req.param('id'),
        parsed.data,
        expectedVersion !== undefined ? { expectedVersion } : undefined,
      )
      return c.json(result)
    } catch (error) {
      if (error instanceof RunNotFoundError) return c.json({ error: 'Run not found' }, 404)
      if (error instanceof RunDecisionForbiddenError) {
        return c.json({ error: error.message }, 403)
      }
      if (error instanceof RunVersionConflictError) {
        return c.json(
          {
            error: error.message,
            expectedVersion: error.expectedVersion,
            actualVersion: error.actualVersion,
          },
          409,
        )
      }
      if (error instanceof RunNotAwaitingHitlError) {
        return c.json({ error: 'Run is not awaiting HITL', status: error.currentStatus }, 409)
      }
      throw error
    }
  })
  // Resuming puts back a heal that ended without a result; it works on the same run and history.
  route.post('/:id/resume', limitRunResumes, bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const control = await parseOptionalControlBody(c)
    if (!control.ok) return c.json({ error: control.error }, 400)
    try {
      const result = await store.resume(c.get('userId'), c.req.param('id'), control.data)
      return result ? c.json(result) : c.json({ error: 'Run not found' }, 404)
    } catch (error) {
      if (error instanceof RunDecisionForbiddenError) return c.json({ error: error.message }, 403)
      if (error instanceof RunRepairMetadataError) {
        return c.json({ error: error.message, reason: error.reason }, 409)
      }
      if (error instanceof RunVersionConflictError) {
        return c.json(
          {
            error: error.message,
            expectedVersion: error.expectedVersion,
            actualVersion: error.actualVersion,
          },
          409,
        )
      }
      throw error
    }
  })

  /**
   * POST /:id/publish — the local desktop runner submits its patch here.
   *
   * Security:
   * - Caller must be authenticated and must own the run (the store checks both).
   * - Run must have execution='local'; worker runs cannot use this path.
   * - Patch integrity is verified server-side by recomputing SHA-256.
   * - Local runs always go to awaiting_hitl; no auto-merge without server sandbox.
   */
  route.post(
    '/:id/publish',
    // The schema caps characters, not bytes: JSON escaping can write one character as up to six
    // bytes (\u0000), so 224k characters of patch, diagnosis and plan fit in at most ~1.35 MB.
    // The limit must not refuse a body the schema would accept.
    bodyLimit({ maxSize: 1536 * 1024 }),
    async (c) => {
      const body = await c.req.json().catch(() => null)
      const parsed = PublishLocalRunRequestSchema.safeParse(body)
      if (!parsed.success) {
        return c.json({ error: 'Invalid publish request', details: parsed.error.issues }, 400)
      }
      try {
        const { patch, candidateHash, diagnosis, plan } = parsed.data
        const result = await store.publishLocal(c.get('userId'), c.req.param('id'), {
          patch,
          candidateHash,
          ...(diagnosis !== undefined ? { diagnosis } : {}),
          ...(plan !== undefined ? { plan } : {}),
        })
        if (!result) return c.json({ error: 'Run not found' }, 404)
        return c.json(result)
      } catch (error) {
        if (error instanceof PublishLocalRunError) {
          const status = error.reason === 'already_published' ? 409 : 400
          return c.json({ error: error.message, reason: error.reason }, status)
        }
        throw error
      }
    },
  )

  /**
   * POST /:id/events — the local runner syncs audit timeline events to the server.
   *
   * Security:
   * - Caller must be authenticated and own the run.
   * - Run must have execution='local'; the worker records its own trail.
   * - Only LOCAL_RUNNER_EVENT_TYPES (heal progress) are accepted; run state events stay server-only.
   * - Payloads are accepted as-is; redaction happens at read time (same as worker path).
   */
  /** A local heal's retrieve may classify a CI-shaped run as a deploy. Nothing else changes. */
  route.post('/:id/kind', async (c) => {
    const body = await c.req.json().catch(() => null)
    if (!SetLocalRunKindRequestSchema.safeParse(body).success) {
      return c.json({ error: 'Invalid kind' }, 400)
    }
    if (!store.setLocalRunKind) return c.json({ error: 'Run not found' }, 404)
    const run = await store.setLocalRunKind(c.get('userId'), c.req.param('id'))
    return run ? c.json(run) : c.json({ error: 'Run not found' }, 404)
  })

  route.post('/:id/events', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = IngestAuditEventsRequestSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'Invalid events payload', details: parsed.error.issues }, 400)
    }
    try {
      const result = await store.ingestEvents(
        c.get('userId'),
        c.req.param('id'),
        parsed.data.events,
      )
      if (!result) return c.json({ error: 'Run not found' }, 404)
      return c.json(result)
    } catch (error) {
      if (error instanceof IngestEventsError) {
        const status = error.reason === 'not_local_run' ? 400 : 403
        return c.json({ error: error.message, reason: error.reason }, status)
      }
      throw error
    }
  })

  route.get('/:id', async (c) => {
    const detail = await store.detail(c.get('userId'), c.req.param('id'))
    if (!detail) return c.json({ error: 'Run not found' }, 404)
    const responseCorrelationId =
      detail.observability?.correlationId ?? extractCorrelationIdFromHeaders(c.req.raw.headers)
    if (responseCorrelationId) {
      c.header(CORRELATION_ID_HEADER, responseCorrelationId)
    }
    return c.json(detail)
  })
  return route
}
