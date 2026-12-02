import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findCli } from './providers/cli.ts'
import { codexHome } from './providers/adapters/codex-endpoint.ts'
import { launchPlan } from '../shared/process.ts'

export type CodexAuthStatus = 'authenticated' | 'missing_cli' | 'signed_out' | 'expired'

export interface CodexAuthCheck {
  readonly status: CodexAuthStatus
  readonly binary?: string
  readonly email?: string | null
  readonly plan?: string | null
  readonly reason?: string
}

const EXPIRY_SKEW_MS = 60_000
const LOGIN_STATUS_TIMEOUT_MS = 15_000

/**
 * Asks the CLI itself whether it is signed in. `codex login status` exits 0 ("Logged in using
 * ChatGPT") when it is and 1 ("Not logged in") when not, wherever the login is stored.
 */
export function codexLoginStatus(binary: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    let plan: ReturnType<typeof launchPlan>
    try {
      plan = launchPlan(binary, ['login', 'status'])
    } catch {
      resolve(false)
      return
    }
    execFile(
      plan.command,
      [...plan.args],
      { env: { ...env, ...plan.env }, timeout: LOGIN_STATUS_TIMEOUT_MS, windowsHide: true },
      (error) => resolve(error === null),
    )
  })
}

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
  loginStatus: (binary: string, env: NodeJS.ProcessEnv) => Promise<boolean> = codexLoginStatus,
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

  // No auth.json is not proof of no login: with `cli_auth_credentials_store` set to "keyring"
  // or "auto", the CLI keeps it in the macOS Keychain or the OS credential store instead.
  const withoutFile = async (): Promise<CodexAuthCheck> =>
    (await loginStatus(binary, env))
      ? { status: 'authenticated', binary, email: null, plan: null }
      : {
          status: 'signed_out',
          binary,
          reason: 'Codex CLI is not signed in. Run `codex login` to authenticate.',
        }

  let raw: string
  try {
    const stat = statSync(authPath)
    if (!stat.isFile()) return await withoutFile()
    raw = await readFile(authPath, 'utf8')
  } catch {
    return await withoutFile()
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

  return {
    status: 'signed_out',
    binary,
    reason: 'Codex CLI is not signed in. Run `codex login`.',
  }
}
