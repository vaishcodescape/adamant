import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import path from 'node:path'
import { PostgresStore } from '../../server/orchestrator/store.ts'

export const testDatabaseUrl = process.env.ADAMANT_TEST_DATABASE_URL
export const testDirectUrl = process.env.ADAMANT_TEST_DIRECT_URL ?? testDatabaseUrl

export async function migrateTestDatabase() {
  if (!testDatabaseUrl) return
  const client = new Client({ connectionString: testDatabaseUrl })
  await client.connect()
  try {
    await migrate(drizzle(client), { migrationsFolder: path.resolve('server/db/drizzle') })
  } finally {
    await client.end()
  }
}

export async function openTestStore() {
  if (!testDatabaseUrl || !testDirectUrl) throw new Error('PostgreSQL test URL is unavailable')
  const hostId = randomUUID()
  const store = await PostgresStore.open({
    databaseUrl: testDatabaseUrl,
    directUrl: testDirectUrl,
    hostId,
  })
  return {
    store,
    hostId,
    async cleanup() {
      const client = new Client({ connectionString: testDatabaseUrl })
      await client.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          `DELETE FROM orchestrator.events e USING orchestrator.workflows w, orchestrator.repositories r
           WHERE e.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.messages m USING orchestrator.workflows w, orchestrator.repositories r
           WHERE m.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.dependencies d USING orchestrator.tasks t, orchestrator.workflows w, orchestrator.repositories r
           WHERE (d.task_id=t.id OR d.dependency_id=t.id) AND t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.tasks t USING orchestrator.workflows w, orchestrator.repositories r
           WHERE t.run_id=w.id AND w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query(
          `DELETE FROM orchestrator.workflows w USING orchestrator.repositories r
           WHERE w.repository_id=r.id AND r.host_id=$1`,
          [hostId],
        )
        await client.query('DELETE FROM orchestrator.repositories WHERE host_id=$1', [hostId])
        await client.query('DELETE FROM orchestrator.hosts WHERE id=$1', [hostId])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        await client.end()
      }
    },
  }
}
