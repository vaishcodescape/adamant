import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PgDialect } from 'drizzle-orm/pg-core'
import { type SQL } from 'drizzle-orm'
import { enqueueGraphStep } from '../../server/api/services/jobs.ts'

describe('enqueueGraphStep', () => {
  const queued = async (runId: string, repositoryId: string) => {
    let query: { sql: string; params: unknown[] } | undefined
    await enqueueGraphStep(
      {
        execute: (async (statement: SQL) => {
          query = new PgDialect().sqlToQuery(statement)
          return []
        }) as never,
      },
      runId,
      repositoryId,
    )
    assert.ok(query)
    return query
  }

  it('puts every run of a repository in that repository’s own queue', async () => {
    const first = await queued('run-1', 'repo-a')
    const second = await queued('run-2', 'repo-a')
    const other = await queued('run-3', 'repo-b')

    assert.match(first.sql, /queue_name := \$\d/)
    assert.ok(first.params.includes('heal:repo-a'))
    assert.ok(second.params.includes('heal:repo-a'))
    assert.ok(other.params.includes('heal:repo-b'))
  })
})
