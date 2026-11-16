import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findCli } from './providers/cli.ts'
import { codexHome } from './providers/adapters/codex-endpoint.ts'

export type CodexAuthStatus = 'authenticated' | 'missing_cli' | 'signed_out' | 'expired'

export interface CodexAuthCheck {
  readonly status: CodexAuthStatus
  readonly binary?: string
  readonly email?: string | null
  readonly plan?: string | null
  readonly reason?: string
}

const EXPIRY_SKEW_MS = 60_000

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) return null
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

/**
 * Inspects the workstation's Codex CLI installation and local authentication.
 * Never transmits tokens or auth contents; credentials remain on the developer's workstation.
 */
export async function checkCodexAuth(
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): Promise<CodexAuthCheck> {
  const binary = findCli('codex', env)
  if (!binary) {
    return {
      status: 'missing_cli',
      reason:
        'Codex CLI is not installed or not found on PATH. Install it and authenticate with `codex login`.',
    }
  }

  const home = codexHome(env)
  const authPath = join(home, 'auth.json')

  let raw: string
  try {
    const stat = statSync(authPath)
    if (!stat.isFile()) {
      return {
        status: 'signed_out',
        binary,
        reason: 'Codex CLI is not signed in. Run `codex login` to authenticate.',
      }
    }
    raw = await readFile(authPath, 'utf8')
  } catch {
    return {
      status: 'signed_out',
      binary,
      reason: 'Codex CLI is not signed in. Run `codex login` to authenticate.',
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      status: 'signed_out',
      binary,
      reason: 'Codex authentication file is corrupt. Run `codex login`.',
    }
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return {
      status: 'signed_out',
      binary,
      reason: 'Codex authentication file is invalid. Run `codex login`.',
    }
  }

  const record = parsed as Record<string, unknown>

  // 1. ChatGPT subscription authentication (OAuth/session)
  if (record.auth_mode === 'chatgpt' || record.tokens) {
    const tokens = record.tokens as Record<string, unknown> | undefined
    const accessToken = typeof tokens?.access_token === 'string' ? tokens.access_token : undefined
    const idToken = typeof tokens?.id_token === 'string' ? tokens.id_token : undefined
    const token = accessToken ?? idToken

    if (!token) {
      return {
        status: 'signed_out',
        binary,
        reason: 'Codex CLI session is missing access tokens. Run `codex login`.',
      }
    }

    const payload = decodeJwtPayload(token)
    if (!payload) {
      return {
        status: 'signed_out',
        binary,
        reason: 'Codex CLI token is malformed. Run `codex login`.',
      }
    }

    const exp = typeof payload.exp === 'number' ? payload.exp * 1000 : null
    if (exp !== null && exp <= nowMs + EXPIRY_SKEW_MS) {
      return {
        status: 'expired',
        binary,
        reason: 'Codex subscription session has expired. Run `codex login`.',
      }
    }

    const email = typeof payload.email === 'string' ? payload.email : null
    const openAiAuth = payload['https://api.openai.com/auth'] as Record<string, unknown> | undefined
    const planType =
      typeof openAiAuth?.chatgpt_plan_type === 'string' ? openAiAuth.chatgpt_plan_type : null

    return {
      status: 'authenticated',
      binary,
      email,
      plan: planType ? `ChatGPT ${planType}` : 'ChatGPT Subscription',
    }
  }

  // 2. OpenAI API Key fallback (if user configured a key in auth.json)
  if (typeof record.OPENAI_API_KEY === 'string' && record.OPENAI_API_KEY.trim().length > 0) {
    return {
      status: 'authenticated',
      binary,
      plan: 'OpenAI API Key',
    }
  }

  return {
    status: 'signed_out',
    binary,
    reason: 'Codex CLI is not signed in. Run `codex login`.',
  }
}
