import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ConflictSettingsSchema, ResolveConflictRequestSchema } from '@adamant/contract'
import { type AuthVariables } from '../middleware/auth.ts'
import { createRateLimit } from '../middleware/rateLimit.ts'
import { type ConflictStore } from '../services/conflictStore.ts'

const REPOSITORY_NOT_FOUND = 'Repository not found'
const INVALID_REQUEST =
  'Send a prNumber, or a sourceBranch and a different targetBranch, to resolve their conflicts.'

// Each request becomes a paid heal, so it shares the run-start budget's shape: a person resolves
// a handful, a script with a session any number.
const RESOLVE_BURST = 10
const RESOLVES_PER_MINUTE = 2

// The repository id is a uuid column: anything else cannot name one, and asking Postgres is a 500.
const uuid = z.uuid()

/**
 * Merge-conflict resolution for the desktop. A request is recorded and answered at once (202);
 * the worker reads GitHub and queues the conflict heal, which is then followed like any heal
 * (GET /runs/:id, /activity). GET lists the requests, the sync's own included, with each heal.
 */
export function createConflictsRoute(
  store: ConflictStore | undefined,
  options: { limitResolves?: MiddlewareHandler } = {},
) {
  const route = new Hono<{ Variables: AuthVariables }>()
  const limitResolves =
    options.limitResolves ??
    createRateLimit({
      burst: RESOLVE_BURST,
      perMinute: RESOLVES_PER_MINUTE,
      clientKey: (c) => `conflicts:${String(c.get('userId'))}`,
      message: 'Too many conflict resolutions started. Try again in a minute.',
    })

  /** The repository id when this user may use it; null after answering 404 or 503. */
  async function repositoryOf(userId: string, id: string): Promise<string | null> {
    if (!store || !uuid.safeParse(id).success) return null
    return (await store.canAccess(userId, id)) ? id : null
  }

  route.get('/repositories/:id/conflicts', async (c) => {
    if (!store) return c.json({ conflicts: [] })
    const id = await repositoryOf(c.get('userId'), c.req.param('id'))
    if (!id) return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    return c.json({ conflicts: await store.list(id) })
  })

  route.post(
    '/repositories/:id/conflicts/resolve',
    limitResolves,
    bodyLimit({ maxSize: 4 * 1024 }),
    async (c) => {
      if (!store) return c.json({ error: 'Conflict resolution needs the hosted API.' }, 503)
      const id = await repositoryOf(c.get('userId'), c.req.param('id'))
      if (!id) return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
      const target = ResolveConflictRequestSchema.safeParse(await c.req.json().catch(() => null))
      if (!target.success) return c.json({ error: INVALID_REQUEST }, 400)

      // A second click while the worker is still reading GitHub gets the same request back.
      const pending = await store.pending(id, target.data)
      if (pending) return c.json(pending, 200)
      return c.json(
        await store.request({ repositoryId: id, userId: c.get('userId'), target: target.data }),
        202,
      )
    },
  )

  route.get('/repositories/:id/conflicts/settings', async (c) => {
    if (!store) return c.json({ error: 'Conflict settings need the hosted API.' }, 503)
    const id = await repositoryOf(c.get('userId'), c.req.param('id'))
    if (!id) return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    // Access is the installation's owner or installer, the same people who manage heal settings.
    return c.json({ ...(await store.settings(id)), canManage: true })
  })

  route.put('/repositories/:id/conflicts/settings', bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!store) return c.json({ error: 'Conflict settings need the hosted API.' }, 503)
    const id = await repositoryOf(c.get('userId'), c.req.param('id'))
    if (!id) return c.json({ error: REPOSITORY_NOT_FOUND }, 404)
    const settings = ConflictSettingsSchema.safeParse(await c.req.json().catch(() => null))
    if (!settings.success) return c.json({ error: 'Send { "autoResolve": true | false }.' }, 400)
    await store.setSettings(id, settings.data)
    return c.json({ ...settings.data, canManage: true })
  })

  return route
}
