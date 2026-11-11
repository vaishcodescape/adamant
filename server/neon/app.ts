import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Hono } from 'hono'
import { createRealtime, rawSql } from '@neon/realtime/server'
import { type Pool } from 'pg'
import { neonAccounts, neonProfiles } from '../db/schema/neon.ts'
import { users } from '../db/schema/users.ts'
import { createNeonTokenVerifier } from './auth.ts'

export type NeonAppOptions = {
  pool: Pool
  authBaseUrl: string
  jwksUrl: string
  realtimeSecret?: string
  databaseName: string
}

export function createNeonApp(options: NeonAppOptions) {
  const db = drizzle(options.pool)
  const verify = createNeonTokenVerifier(options.authBaseUrl, options.jwksUrl)
  const realtime = options.realtimeSecret
    ? createRealtime({ secret: options.realtimeSecret, db: options.databaseName })
    : undefined
  const app = new Hono<{ Variables: { subject: string } }>()

  app.use('*', async (c, next) => {
    const subject = await verify(c.req.header('authorization'))
    if (!subject) return c.json({ error: 'Unauthorized' }, 401)
    c.set('subject', subject)
    await next()
  })

  async function account(subject: string) {
    return db.transaction(async (tx) => {
      // Serialize first login for the same subject; no email-based implicit linking.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${subject}, 0))`)
      const [existing] = await tx
        .select()
        .from(neonAccounts)
        .where(eq(neonAccounts.subject, subject))
      if (existing) return existing.userId
      const id = randomUUID()
      await tx.insert(users).values({ id, username: `neon-${id}` })
      await tx.insert(neonAccounts).values({ subject, userId: id })
      await tx.insert(neonProfiles).values({ userId: id })
      return id
    })
  }

  app.get('/me', async (c) => {
    const userId = await account(c.get('subject'))
    const [row] = await db
      .select({ id: users.id, username: users.username, displayName: neonProfiles.displayName })
      .from(users)
      .innerJoin(neonProfiles, eq(users.id, neonProfiles.userId))
      .where(eq(users.id, userId))
    return c.json({ data: row })
  })

  app.put('/profile', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    if (
      !body ||
      typeof body !== 'object' ||
      !('displayName' in body) ||
      typeof body.displayName !== 'string' ||
      body.displayName.length > 120
    ) {
      return c.json({ error: 'displayName must be a string of at most 120 characters' }, 400)
    }
    const userId = await account(c.get('subject'))
    const [row] = await db
      .update(neonProfiles)
      .set({ displayName: body.displayName, updatedAt: new Date() })
      .where(and(eq(neonProfiles.userId, userId)))
      .returning({
        displayName: neonProfiles.displayName,
        updatedAt: neonProfiles.updatedAt,
        txid: sql<string>`pg_current_xact_id()::text`,
      })
    return c.json({ data: row })
  })

  app.post('/profile/live', async (c) => {
    if (!realtime) return c.json({ error: 'Realtime is not configured' }, 503)
    const userId = await account(c.get('subject'))
    const query = rawSql<{ user_id: string; display_name: string; updated_at: string }>(
      'SELECT user_id, display_name, updated_at FROM neon_profiles WHERE user_id = $1::uuid',
      [userId],
    )
    return c.json(await realtime.seal({ query }))
  })
  return app
}
