/**
 * Secret masking shared by the agent, the worker and the API. It lives outside
 * server/agent because server/api must not import the agent, and the API
 * redacts again what it reads back (patch diffs, PR bodies).
 */
const SECRET_VALUE_SHAPES: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // Project and Anthropic keys (`sk-proj-…`, `sk-ant-…`) carry `_`; without it
  // the match stopped at the first one and printed the rest of the key.
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/gi,
  // URL-embedded credentials (`https://user:secret@host`, `postgres://user:secret@host`).
  /(\b(?:https?|postgres(?:ql)?):\/\/[^\s/:@]+:)[^\s/@]+(@)/gi,
  // Explicit high-sensitivity env / config assignments.
  /(\b(?:GITHUB_WEBHOOK_SECRET|GITHUB_APP_PRIVATE_KEY|ADAMANT_GIT_TOKEN|ADAMANT_SESSION|OPENROUTER_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|CURSOR_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|ADAMANT_CODEX_ACCESS_TOKEN|AWS_SECRET_ACCESS_KEY)\s*=\s*)([^\s"';]+|"[^"\n]*"|'[^'\n]*')/gi,
]

export const REDACTED = '[redacted]'

/**
 * Masks secret-shaped values anywhere in free text (logs, model output, PR
 * bodies). A secret spanning lines keeps its line count, so a `file:line`
 * read off the redacted text still points at the right line.
 */
const SECRET_KEY_VALUE_SHAPE =
  /\b(lease[_-]?token|fence[_-]?token|api[_-]?key|secret|password|token)\s*[:=]\s*[^\s,;]+/gi

export function redactText(value: string, extraSecrets: readonly string[] = []): string {
  let out = SECRET_VALUE_SHAPES.reduce((text, shape) => {
    return text.replace(shape, (match, prefix?: string, suffix?: string) => {
      // Patterns with capture groups keep key names/URL scheme visible while scrubbing the secret value.
      if (typeof prefix === 'string' && typeof suffix === 'string') {
        if (prefix.endsWith(':')) {
          return `${prefix}${REDACTED}${suffix}`
        }
        return `${prefix}${REDACTED}${suffix.replace(/[^\n]/g, '')}`
      }
      return REDACTED + match.replace(/[^\n]/g, '')
    })
  }, value)
  for (const secret of extraSecrets) {
    if (secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join(REDACTED)
    }
  }
  return out
}

/**
 * Recursively scrubs strings inside structured payloads (audit events, metadata objects)
 * without mutating the original object or exceeding safe nesting bounds.
 */
export function redactStructuredValue(
  value: unknown,
  extraSecrets: readonly string[] = [],
  depth = 0,
): unknown {
  if (depth > 8) return REDACTED
  if (typeof value === 'string') return redactText(value, extraSecrets)
  if (Array.isArray(value)) {
    return value.map((item) => redactStructuredValue(item, extraSecrets, depth + 1))
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactStructuredValue(item, extraSecrets, depth + 1)
    }
    return out
  }
  return value
}

/**
 * Redacts free text plus explicit secret/token values (for example active lease tokens)
 * and `leaseToken=...` key-value pairs before any telemetry leaves the worker or API.
 */
export function redactTelemetryText(value: string, extraSecrets: readonly string[] = []): string {
  let scrubbed = value.replace(SECRET_KEY_VALUE_SHAPE, `$1=${REDACTED}`)
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 6) {
      scrubbed = scrubbed.split(secret).join(REDACTED)
    }
  }
  return redactText(scrubbed)
}
