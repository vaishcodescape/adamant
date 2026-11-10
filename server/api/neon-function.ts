import { attachDatabasePool } from '@neon/functions'
import { Pool } from 'pg'
import { createNeonApp } from '../neon/app.ts'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const databaseUrl = required('DATABASE_URL')
const pool = new Pool({ connectionString: databaseUrl, max: 5 })
attachDatabasePool(pool)
const realtimeSecret = process.env.ADAMANT_REALTIME_SECRET ?? process.env.NEON_REALTIME_SECRET

export default createNeonApp({
  pool,
  authBaseUrl: required('NEON_AUTH_BASE_URL'),
  jwksUrl: required('NEON_AUTH_JWKS_URL'),
  databaseName: decodeURIComponent(new URL(databaseUrl).pathname.slice(1)),
  ...(realtimeSecret ? { realtimeSecret } : {}),
})
