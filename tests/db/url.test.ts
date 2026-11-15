import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { databaseUrl, directDatabaseUrl } from '../../server/db/url.ts'

const pooled =
  'postgresql://u:p@ep-quiet-paper-123-pooler.c-4.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'

describe('database URL', () => {
  it('prefers NEON_DATABASE_URL and falls back to DATABASE_URL', () => {
    assert.equal(databaseUrl({ NEON_DATABASE_URL: 'a', DATABASE_URL: 'b' }), 'a')
    assert.equal(databaseUrl({ DATABASE_URL: 'b' }), 'b')
    assert.equal(databaseUrl({ NEON_DATABASE_URL: '', DATABASE_URL: 'b' }), 'b')
    assert.equal(databaseUrl({}), undefined)
  })

  it('uses a named direct URL first', () => {
    assert.equal(
      directDatabaseUrl({ NEON_DATABASE_URL: pooled, NEON_DATABASE_URL_UNPOOLED: 'direct' }),
      'direct',
    )
    assert.equal(directDatabaseUrl({ DATABASE_URL_UNPOOLED: 'legacy' }), 'legacy')
  })

  it('derives the direct URL from a Neon pooled one', () => {
    assert.equal(
      directDatabaseUrl({ NEON_DATABASE_URL: pooled }),
      'postgresql://u:p@ep-quiet-paper-123.c-4.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
    )
  })

  it('derives nothing from a URL that is not pooled or not a URL', () => {
    assert.equal(
      directDatabaseUrl({ DATABASE_URL: 'postgres://adamant@localhost:5432/adamant' }),
      undefined,
    )
    assert.equal(directDatabaseUrl({ DATABASE_URL: 'not a url' }), undefined)
    assert.equal(directDatabaseUrl({}), undefined)
  })
})
