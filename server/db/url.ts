/**
 * Where the database is. `NEON_DATABASE_URL` is the name to set; `DATABASE_URL` still works,
 * because Neon Functions inject that name and older `.env` files use it.
 */
export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.NEON_DATABASE_URL || env.DATABASE_URL || undefined
}

/**
 * A direct (unpooled) connection, for LISTEN, migrations and session advisory locks, none of
 * which work through Neon's transaction pooler. Named explicitly, or else derived from a Neon
 * pooled URL by dropping `-pooler` from its host. Undefined when there is nothing to go on.
 */
export function directDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = env.NEON_DATABASE_URL_UNPOOLED || env.DATABASE_URL_UNPOOLED
  if (named) return named
  const pooled = databaseUrl(env)
  if (!pooled) return undefined
  try {
    const url = new URL(pooled)
    if (!url.hostname.includes('-pooler.')) return undefined
    url.hostname = url.hostname.replace('-pooler.', '.')
    return url.toString()
  } catch {
    return undefined
  }
}
