import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { RepositoryHealSettingsSchema } from '@adamant/contract'
import { type AuthVariables } from '../middleware/auth.ts'
import { type createRepositoryHealSettingsStore } from '../services/repositoryHealSettings.ts'

const NOT_MANAGER = 'Only the GitHub installation owner or installer can change automatic healing.'

export function createRepositoryHealSettingsRoute(
  store: ReturnType<typeof createRepositoryHealSettingsStore>,
) {
  const route = new Hono<{ Variables: AuthVariables }>()
  route.get('/repositories/heal-settings', async (c) =>
    c.json({ repositories: await store.readAll(c.get('userId')) }),
  )
  route.post('/repositories/heal-settings/stop-all', async (c) =>
    c.json({ stopped: await store.stopAll(c.get('userId')) }),
  )
  route.get('/repositories/:id/heal-settings', async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'))
    if (!id.success) return c.json({ error: 'Invalid repository' }, 400)
    const settings = await store.read(c.get('userId'), id.data)
    return settings ? c.json(settings) : c.json({ error: 'Repository not found' }, 404)
  })
  route.put('/repositories/:id/heal-settings', bodyLimit({ maxSize: 4096 }), async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'))
    const settings = RepositoryHealSettingsSchema.safeParse(await c.req.json().catch(() => null))
    if (!id.success || !settings.success)
      return c.json({ error: 'Invalid repository heal settings' }, 400)
    if (!(await store.canManage(c.get('userId'), id.data)))
      return c.json({ error: NOT_MANAGER }, 403)
    await store.write(id.data, settings.data)
    const updated = await store.read(c.get('userId'), id.data)
    return updated ? c.json(updated) : c.json({ error: 'Repository not found' }, 404)
  })
  return route
}
