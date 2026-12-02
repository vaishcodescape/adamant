import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { providerCredentials, type Db } from '../db/client.ts'

/**
 * The provider keys users set in the desktop app, sealed at rest. The API seals one when it is
 * saved; the worker opens it for a heal it runs for that user. Neither ever logs or returns it.
 */
export const CREDENTIALS_KEY_ENV = 'ADAMANT_CREDENTIALS_KEY'

export const CREDENTIAL_PROVIDERS = ['cursor', 'codex', 'claude'] as const
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number]

/**
 * Where a heal's environment carries each person's subscription. Claude Code reads its token
 * from `CLAUDE_CODE_OAUTH_TOKEN` itself; the Codex pair is read by the worker's Codex client.
 */
export const SUBSCRIPTION_ENV = {
  cursor: 'CURSOR_API_KEY',
  claude: 'CLAUDE_CODE_OAUTH_TOKEN',
  codexToken: 'ADAMANT_CODEX_ACCESS_TOKEN',
  codexAccount: 'ADAMANT_CODEX_ACCOUNT_ID',
  codexModel: 'ADAMANT_CODEX_MODEL',
} as const

/**
 * The part of a Codex CLI login the server keeps: the access token and the account it is for.
 * Never the refresh token, so the server cannot renew the login and, by renewing it, sign out
 * the Codex CLI on the person's computer. The desktop app sends a new one when the CLI renews.
 */
export interface CodexLogin {
  readonly accessToken: string
  readonly accountId: string
  /** The model the Codex CLI is set to. Absent when the desktop did not send one. */
  readonly model?: string
}

const CODEX_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

/** A model slug worth storing. `gpt-6` is the API default a ChatGPT account rejects. */
function codexModel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const model = value.trim()
  if (model === 'gpt-6' || !CODEX_MODEL.test(model)) return undefined
  return model
}

/** A sealed Codex value read back, or null when it is not one. */
export function parseCodexLogin(value: string): CodexLogin | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    const { accessToken, accountId } = record
    if (typeof accessToken !== 'string' || typeof accountId !== 'string') return null
    if (accessToken.length === 0 || accountId.length === 0) return null
    const model = codexModel(record.model)
    return { accessToken, accountId, ...(model ? { model } : {}) }
  } catch {
    return null
  }
}

/** What the app may be told about a saved key. */
export interface CredentialSummary {
  readonly hint: string
  readonly email: string | null
  readonly updatedAt: string
}

export class CredentialsUnavailableError extends Error {
  constructor() {
    super(`This server cannot store provider keys until ${CREDENTIALS_KEY_ENV} is set.`)
    this.name = 'CredentialsUnavailableError'
  }
}

const VERSION = 'v1'

/** 32 bytes, as base64 or hex. Anything else is treated as unset, never as a weak key. */
function sealingKey(env: NodeJS.ProcessEnv): Buffer | null {
  const raw = env[CREDENTIALS_KEY_ENV]?.trim()
  if (!raw) return null
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  return key.length === 32 ? key : null
}

export function canSealCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  return sealingKey(env) !== null
}

/** The provider and user are bound in as associated data, so a row moved to another fails. */
function context(userId: string, provider: CredentialProvider): Buffer {
  return Buffer.from(`${provider}:${userId}`)
}

export function sealCredential(
  value: string,
  userId: string,
  provider: CredentialProvider,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = sealingKey(env)
  if (key === null) throw new CredentialsUnavailableError()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(userId, provider))
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [VERSION, ...[iv, cipher.getAuthTag(), body].map((part) => part.toString('base64'))].join(
    '.',
  )
}

/** Null when it cannot be opened: no sealing key here, a rotated one, or a tampered row. */
export function openCredential(
  sealed: string,
  userId: string,
  provider: CredentialProvider,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const key = sealingKey(env)
  const [version, iv, tag, body] = sealed.split('.')
  if (key === null || version !== VERSION) return null
  if (iv === undefined || tag === undefined || body === undefined) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
    decipher.setAAD(context(userId, provider))
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString(
      'utf8',
    )
  } catch {
    return null
  }
}

export interface CredentialStore {
  summary(userId: string, provider: CredentialProvider): Promise<CredentialSummary | null>
  /** The key in the clear, for a heal. Null when none is saved or it cannot be opened here. */
  open(userId: string, provider: CredentialProvider): Promise<string | null>
  /** `hint` defaults to the value's last four characters. */
  save(
    userId: string,
    provider: CredentialProvider,
    value: string,
    email: string | null,
    hint?: string,
  ): Promise<CredentialSummary>
  remove(userId: string, provider: CredentialProvider): Promise<void>
}

export function createPostgresCredentialStore(
  db: Db,
  env: NodeJS.ProcessEnv = process.env,
): CredentialStore {
  const where = (userId: string, provider: CredentialProvider) =>
    and(eq(providerCredentials.userId, userId), eq(providerCredentials.provider, provider))
  const summaryOf = (row: {
    hint: string
    email: string | null
    updatedAt: Date
  }): CredentialSummary => ({
    hint: row.hint,
    email: row.email,
    updatedAt: row.updatedAt.toISOString(),
  })
  return {
    async summary(userId, provider) {
      const rows = await db
        .select({
          hint: providerCredentials.hint,
          email: providerCredentials.email,
          updatedAt: providerCredentials.updatedAt,
        })
        .from(providerCredentials)
        .where(where(userId, provider))
        .limit(1)
      return rows[0] ? summaryOf(rows[0]) : null
    },
    async open(userId, provider) {
      const rows = await db
        .select({ sealed: providerCredentials.sealed })
        .from(providerCredentials)
        .where(where(userId, provider))
        .limit(1)
      return rows[0] ? openCredential(rows[0].sealed, userId, provider, env) : null
    },
    async save(userId, provider, value, email, hint = value.slice(-4)) {
      const sealed = sealCredential(value, userId, provider, env)
      const now = new Date()
      const [row] = await db
        .insert(providerCredentials)
        .values({ userId, provider, sealed, hint, email, updatedAt: now })
        .onConflictDoUpdate({
          target: [providerCredentials.userId, providerCredentials.provider],
          set: { sealed, hint, email, updatedAt: now },
        })
        .returning({
          hint: providerCredentials.hint,
          email: providerCredentials.email,
          updatedAt: providerCredentials.updatedAt,
        })
      if (!row) throw new Error('The key was not saved')
      return summaryOf(row)
    },
    async remove(userId, provider) {
      await db.delete(providerCredentials).where(where(userId, provider))
    },
  }
}

/** Sealed the same way, kept in a map: for tests and the API without Postgres. */
export function createMemoryCredentialStore(
  env: NodeJS.ProcessEnv = process.env,
): CredentialStore & {
  readonly rows: Map<string, { sealed: string; summary: CredentialSummary }>
} {
  const rows = new Map<string, { sealed: string; summary: CredentialSummary }>()
  const id = (userId: string, provider: CredentialProvider) => `${provider}:${userId}`
  return {
    rows,
    async summary(userId, provider) {
      return rows.get(id(userId, provider))?.summary ?? null
    },
    async open(userId, provider) {
      const row = rows.get(id(userId, provider))
      return row ? openCredential(row.sealed, userId, provider, env) : null
    },
    async save(userId, provider, value, email, hint = value.slice(-4)) {
      const summary = { hint, email, updatedAt: new Date().toISOString() }
      rows.set(id(userId, provider), {
        sealed: sealCredential(value, userId, provider, env),
        summary,
      })
      return summary
    },
    async remove(userId, provider) {
      rows.delete(id(userId, provider))
    },
  }
}

/**
 * The environment a heal or a model list runs with for this user: the server's, with the
 * subscriptions this person connected in the desktop app (Cursor's key, their Claude Code token,
 * their Codex login), or none. A credential set on the server itself is never used in place of
 * the person's own, so a heal runs on exactly what the Providers settings say it can. Operator
 * API keys such as OPENAI_API_KEY are not subscriptions and stay as they are.
 */
export function credentialEnv(
  store: CredentialStore,
  base: NodeJS.ProcessEnv = process.env,
): (userId: string | null) => Promise<NodeJS.ProcessEnv> {
  return async (userId) => {
    const env = { ...base }
    for (const name of Object.values(SUBSCRIPTION_ENV)) delete env[name]
    if (userId === null) return env
    const open = (provider: CredentialProvider) => store.open(userId, provider).catch(() => null)
    const [cursor, claude, codex] = await Promise.all([
      open('cursor'),
      open('claude'),
      open('codex'),
    ])
    if (cursor !== null) env[SUBSCRIPTION_ENV.cursor] = cursor
    if (claude !== null) env[SUBSCRIPTION_ENV.claude] = claude
    const login = codex === null ? null : parseCodexLogin(codex)
    if (login !== null) {
      env[SUBSCRIPTION_ENV.codexToken] = login.accessToken
      env[SUBSCRIPTION_ENV.codexAccount] = login.accountId
      if (login.model !== undefined) env[SUBSCRIPTION_ENV.codexModel] = login.model
    }
    return env
  }
}
